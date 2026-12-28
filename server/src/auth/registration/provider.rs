use super::*;
use jsonwebtoken::{
    Algorithm, DecodingKey, Validation, decode, decode_header,
    jwk::{JwkSet, KeyAlgorithm, KeyOperations, PublicKeyUse},
};
use serde::Deserialize;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use url::Url;

pub(super) const ISSUER: &str = "https://oauth.telegram.org";
pub(super) struct Provider {
    pub id: String,
    secret: String,
    pub redirect: String,
    client: reqwest::Client,
    keys: Mutex<Option<(Instant, JwkSet)>>,
}

async fn fetch(request: reqwest::RequestBuilder) -> Option<Value> {
    let mut response = request.send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > 65536 {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).ok()
}

impl Provider {
    pub fn load() -> Option<Self> {
        let var = |key| {
            std::env::var(key)
                .ok()
                .map(|v| v.trim().to_owned())
                .filter(|v| !v.is_empty())
        };
        let id = var("TELEGRAM_CLIENT_ID")?;
        let redirect = var("TELEGRAM_REDIRECT_URI")?;
        let u = Url::parse(&redirect).ok()?;
        if !id.bytes().all(|b| b.is_ascii_digit())
            || !u.username().is_empty()
            || u.password().is_some()
            || u.query().is_some()
            || u.fragment().is_some()
            || u.path() != "/api/v1/auth/telegram/callback"
            || !(u.scheme() == "https"
                || (u.scheme() == "http"
                    && matches!(u.host_str(), Some("localhost" | "127.0.0.1"))))
        {
            return None;
        }
        let _ = tokio_rustls::rustls::crypto::aws_lc_rs::default_provider().install_default();
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(8))
            .build()
            .ok()?;
        Some(Self {
            id,
            redirect,
            secret: var("TELEGRAM_CLIENT_SECRET")?,
            client,
            keys: Mutex::new(None),
        })
    }

    async fn key(&self, kid: Option<&str>) -> Option<DecodingKey> {
        let mut cache = self.keys.lock().await;
        if let Some((at, keys)) = cache.as_ref() {
            let key = select(keys, kid);
            if at.elapsed() < Duration::from_secs(if key.is_some() { 600 } else { 30 }) {
                return key;
            }
        }
        let raw = fetch(
            self.client
                .get(format!("{ISSUER}/.well-known/jwks.json"))
                .timeout(Duration::from_secs(5)),
        )
        .await?;
        let keys = parse_keys(raw)?;
        let key = select(&keys, kid);
        *cache = Some((Instant::now(), keys));
        key
    }

    pub async fn exchange(&self, code: &str, verifier: &str) -> Option<(String, String)> {
        let tokens = fetch(
            self.client
                .post(format!("{ISSUER}/token"))
                .basic_auth(&self.id, Some(&self.secret))
                .form(&[
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("redirect_uri", &self.redirect),
                    ("client_id", &self.id),
                    ("code_verifier", verifier),
                ]),
        )
        .await?;
        let token = tokens["id_token"].as_str()?;
        let header = decode_header(token).ok()?;
        if header.alg != Algorithm::RS256 || header.crit.is_some() {
            return None;
        }
        let key = self.key(header.kid.as_deref()).await?;
        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_issuer(&[ISSUER]);
        validation.set_audience(&[&self.id]);
        validation.set_required_spec_claims(&["iss", "aud", "sub", "exp"]);
        validation.validate_nbf = true;
        validation.leeway = 30;
        let claims = decode::<Claims>(token, &key, &validation).ok()?.claims;
        let now = jsonwebtoken::get_current_timestamp();
        if claims.sub.is_empty()
            || claims.sub.encode_utf16().count() > 255
            || claims.iat > now + 30
            || claims.iat < now - 630
            || claims.exp <= now - 30
            || claims.iss != ISSUER
            || claims.azp.as_ref().is_some_and(|s| s != &self.id)
            || (claims.aud.as_array().is_some_and(|a| a.len() > 1) && claims.azp.is_none())
        {
            return None;
        }
        static CONTROL: LazyLock<regex::Regex> =
            LazyLock::new(|| regex::Regex::new(r"[\p{Cc}\p{Cf}]").unwrap());
        let name = CONTROL.replace_all(claims.name.as_str().unwrap_or_default(), "");
        let name: String = trim(&name).chars().take(50).collect();
        Some((
            claims.sub,
            if valid_name(&name) {
                name
            } else {
                "Пользователь Telegram".into()
            },
        ))
    }
}

#[derive(Deserialize, Clone)]
struct Claims {
    sub: String,
    iss: String,
    iat: u64,
    exp: u64,
    aud: Value,
    #[serde(default, deserialize_with = "present_azp")]
    azp: Option<String>,
    #[serde(default)]
    name: Value,
}

// Missing azp is allowed for one audience. An explicit null is not a client ID.
fn present_azp<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

fn select(keys: &JwkSet, kid: Option<&str>) -> Option<DecodingKey> {
    let mut candidates = keys.keys.iter().filter(|k| {
        let c = &k.common;
        matches!(k.algorithm, jsonwebtoken::jwk::AlgorithmParameters::RSA(_))
            && kid.is_none_or(|id| c.key_id.as_deref() == Some(id))
            && matches!(c.key_algorithm, None | Some(KeyAlgorithm::RS256))
            && matches!(c.public_key_use, None | Some(PublicKeyUse::Signature))
            && c.key_operations
                .as_ref()
                .is_none_or(|ops| ops.contains(&KeyOperations::Verify))
    });
    let key = candidates.next()?;
    if candidates.next().is_some() {
        return None;
    }
    DecodingKey::from_jwk(key).ok()
}

fn parse_keys(raw: Value) -> Option<JwkSet> {
    // Telegram publishes ES256K alongside RS256. Deserialize only eligible keys.
    let keys = raw["keys"]
        .as_array()?
        .iter()
        .filter(|key| key["kty"] == "RSA" && key.get("alg").is_none_or(|alg| alg == "RS256"))
        .map(|key| serde_json::from_value(key.clone()))
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    Some(JwkSet { keys })
}

#[test]
fn mixed_telegram_jwks() {
    let keys = parse_keys(json!({"keys":[
        {"kty":"EC","alg":"ES256K","crv":"secp256k1","x":"x","y":"y"},
        {"kty":"RSA","alg":"RS256","kid":"login","n":"AQAB","e":"AQAB"}
    ]}))
    .unwrap();
    assert_eq!(keys.keys.len(), 1);
    assert_eq!(keys.keys[0].common.key_id.as_deref(), Some("login"));
}
