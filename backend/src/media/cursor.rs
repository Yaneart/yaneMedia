use super::*;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;
use std::{
    sync::LazyLock,
    time::{SystemTime, UNIX_EPOCH},
};

fn signer() -> Hmac<Sha256> {
    static KEY: LazyLock<Vec<u8>> = LazyLock::new(|| match std::env::var("CURSOR_SECRET") {
        Ok(s) if s.len() >= 32 => s.into_bytes(),
        _ => {
            let mut key = vec![0; 32];
            getrandom::fill(&mut key).expect("cursor secret");
            key
        }
    });
    Hmac::new_from_slice(&KEY).expect("HMAC key")
}

pub(super) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

pub(super) fn digest(input: &str) -> String {
    B64.encode(
        signer()
            .chain_update(input.as_bytes())
            .finalize()
            .into_bytes(),
    )
}

pub(super) fn encode(payload: Value) -> String {
    encode_scoped(payload, "")
}

pub(super) fn encode_scoped(payload: Value, prefix: &str) -> String {
    let encoded = B64.encode(payload.to_string());
    format!("{encoded}.{}", digest(&format!("{prefix}{encoded}")))
}

pub(super) fn decode(cursor: &str) -> Option<Value> {
    decode_scoped(cursor, "")
}

pub(super) fn decode_scoped(cursor: &str, prefix: &str) -> Option<Value> {
    let (encoded, sig) = cursor.split_once('.')?;
    signer()
        .chain_update(prefix.as_bytes())
        .chain_update(encoded.as_bytes())
        .verify_slice(&B64.decode(sig).ok()?)
        .ok()?;
    let body: Value = serde_json::from_slice(&B64.decode(encoded).ok()?).ok()?;
    (body["expiresAt"].as_u64()? > now()).then_some(body)
}
