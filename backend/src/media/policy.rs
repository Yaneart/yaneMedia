use super::*;
use ipnet::IpNet;
use std::{net::IpAddr, sync::LazyLock};

pub(super) fn public(ip: IpAddr) -> bool {
    static BLOCKED: LazyLock<Vec<IpNet>> = LazyLock::new(|| {
        [
            "0.0.0.0/8",
            "10.0.0.0/8",
            "100.64.0.0/10",
            "127.0.0.0/8",
            "169.254.0.0/16",
            "172.16.0.0/12",
            "192.0.0.0/24",
            "192.0.2.0/24",
            "192.88.99.0/24",
            "192.168.0.0/16",
            "198.18.0.0/15",
            "198.51.100.0/24",
            "203.0.113.0/24",
            "224.0.0.0/3",
            "2001::/23",
            "2001:db8::/32",
            "2002::/16",
            "3fff::/20",
        ]
        .map(|s| s.parse().unwrap())
        .into()
    });
    if let IpAddr::V6(v6) = ip
        && v6.segments()[0] >> 13 != 1
    {
        return false;
    }
    !BLOCKED.iter().any(|net| net.contains(&ip))
}

pub(super) fn valid(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http")
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && match url.host() {
            Some(url::Host::Domain(d)) => d.contains('.') && !d.ends_with('.'),
            Some(url::Host::Ipv4(ip)) => public(ip.into()),
            Some(url::Host::Ipv6(ip)) => public(ip.into()),
            None => false,
        }
}

pub(super) fn metadata(provider: &str, url: &Url) -> bool {
    valid(url)
        && url.scheme() == "https"
        && url.port().is_none()
        && matches!(
            (provider, url.host_str().unwrap()),
            ("tmdb-official", "api.themoviedb.org")
                | ("tmdb", "tmdb.stremio.ru")
                | ("cinemeta", "v3-cinemeta.strem.io")
                | ("tvmaze", "api.tvmaze.com")
                | (
                    "wikidata" | "wikidata-identity",
                    "www.wikidata.org" | "query.wikidata.org"
                )
                | ("shikimori-graphql", "shikimori.io")
                | (
                    "shikimori" | "shikimori-identity" | "shikimori-cinema-identity",
                    "shikimori.one"
                )
                | ("anilist" | "anilist-identity", "graphql.anilist.co")
                | ("aderom-identity", "aderom.net")
        )
}

pub(super) fn stream(q: &StreamRequest, filmix: &Url) -> bool {
    let url = &q.url;
    if !valid(url) {
        return false;
    }
    if q.provider == "filmix-streaming" {
        return url.origin() == filmix.origin();
    }
    if url.scheme() != "https" || url.port().is_some() {
        return false;
    }
    match (q.provider, url.host_str().unwrap()) {
        ("kodik-streaming", "kodik-api.com")
        | ("collaps-streaming", "apicollaps.cc")
        | ("alloha-streaming", "api.alloha.tv")
        | ("mirage-streaming", "api.apbugall.org")
        | ("aderom-streaming", "www.wikidata.org" | "aderom.net" | "gencit.info")
        | ("aniliberty-streaming", "aniliberty.top")
        | ("veoveo-streaming" | "veoveo-embed", "api.rstprgapipt.com")
        | ("videohub-streaming", "plapi.cdnvideohub.com") => true,
        ("veoveo-streaming", _) => q.response == StreamResponse::Manifest,
        _ => false,
    }
}

pub(super) fn limit(q: &StreamRequest) -> usize {
    if matches!(
        q.response,
        StreamResponse::Status | StreamResponse::Manifest
    ) {
        return 0;
    }
    let kib = match q.provider {
        "videohub-streaming" if q.url.path().contains("/video/") => 256,
        "veoveo-streaming" | "veoveo-embed" if q.response == StreamResponse::Html => 512,
        "aderom-streaming" if q.url.host_str() == Some("www.wikidata.org") => 64,
        "aderom-streaming" => 256,
        "kodik-streaming" | "collaps-streaming" | "alloha-streaming" | "mirage-streaming" => 4096,
        _ => 2048,
    };
    kib * 1024
}
