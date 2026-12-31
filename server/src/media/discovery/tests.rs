use super::*;
use tokio::time::advance;

pub(super) fn row() -> Value {
    json!({
    "title":"Shogun S01E02-04 1080p WEB-DL Rus Sub","voices":["Дубляж","LostFilm"],
    "tracker":"kinozal,rutor","url":"https://rutor.info/torrent/1",
    "size":1024,"sid":3,"createTime":"2020-01-01T01:00:00+01:00",
    "magnet":format!("magnet:?xt=urn:btih:{}&dn=secret","ab".repeat(20))
    })
}
#[test]
fn ignores_dates_outside_utc_range() {
    let mut data = row();
    for date in ["0000-01-01T00:00:00+01:00", "9999-12-31T23:59:59-01:00"] {
        data["createTime"] = json!(date);
        assert!(release::parse(&data, true).unwrap().published.is_none());
    }
}
#[test]
fn public_only() {
    let mut data = row();
    let r = release::parse(&data, true).unwrap();
    assert_eq!(r.tracker, "Rutor");
    assert_eq!(
        release::iso(r.published.unwrap()),
        "2020-01-01T00:00:00.000Z"
    );
    assert!(!r.magnet.contains("secret"));
    let base = r.magnet;
    for t in [
        "https://host/secret/announce",
        "udp://127.0.0.1:80",
        "https://user@tracker.test/announce",
        "https://tracker.test/announce?key=secret",
        "udp://x.local:80",
        "udp://localhost.:80",
    ] {
        data["magnet"] = json!(format!("{base}&tr={t}"));
        assert!(release::parse(&data, true).is_none(), "{t}");
    }
    data["magnet"] = json!(format!("{base}&tr=https://bt2.t-ru.org/ann?magnet"));
    assert!(release::parse(&data, true).is_some());
    data["url"] = json!("https://fake.rutor.info/torrent/1");
    assert!(release::parse(&data, true).is_none());
    data["bytes"] = json!(10);
    data["trackerId"] = json!("nyaasi");
    data["magnetUrl"] = json!(base);
    data["hash"] = json!("ff".repeat(20));
    assert!(release::parse(&data, false).is_none());
}
#[tokio::test(start_paused = true)]
async fn expiry_and_rank() {
    let d = Discovery::load().unwrap();
    let b = catalogs::Batch {
        rows: Arc::from([release::parse(&row(), true).unwrap()]),
        degraded: false,
        stale: false,
    };
    let id = Identity {
        titles: vec!["Shōgun"],
        year: None,
        kind: "tv",
        season: Some(1),
        episode: Some(3),
    };
    let res = d.publish("a", "work", &id, &[b], false).unwrap();
    async fn data(r: Response) -> Value {
        let body = axum::body::to_bytes(r.into_body(), 4096).await.unwrap();
        serde_json::from_slice::<Value>(&body).unwrap()["data"].take()
    }
    let v = data(res).await;
    let c = &v["candidates"][0];
    assert_eq!(c["score"], 154);
    assert_eq!(
        c["reasons"],
        json!([
            "title_match",
            "season_match",
            "episode_match",
            "quality_label",
            "russian_voice_claim",
            "studio_claim",
            "russian_subtitles_claim",
            "seeders"
        ])
    );
    let key = c["candidateRef"].as_str().unwrap();
    assert_eq!(d.resolve("b", key).status(), 404);
    advance(TTL - Duration::from_secs(10)).await;
    let expires = data(d.resolve("a", key)).await;
    let end = time::OffsetDateTime::parse(
        expires["expiresAt"].as_str().unwrap(),
        &time::format_description::well_known::Rfc3339,
    )
    .unwrap();
    assert!((9..=10).contains(&(end - time::OffsetDateTime::now_utc()).whole_seconds()));
    advance(Duration::from_secs(10)).await;
    assert_eq!(d.resolve("a", key).status(), 404);
}
#[tokio::test(start_paused = true)]
async fn fixed_and_rolling_limits() {
    let b = admission::Budgets::default();
    for _ in 0..6 {
        drop(b.acquire("a", false).unwrap());
        b.admit("a").unwrap();
    }
    assert!(b.acquire("a", false).is_err());
    advance(Duration::from_secs(59)).await;
    assert_eq!(b.admit("a").unwrap_err().headers()[RETRY_AFTER], "1");
    advance(Duration::from_secs(1)).await;
    b.admit("a").unwrap();
    let slots = ["a", "b", "c", "d"].map(|who| b.acquire(who, false).unwrap());
    assert!(b.acquire("e", false).is_err());
    drop(slots);
    for _ in 0..20 {
        drop(b.acquire("a", true).unwrap());
    }
    assert!(b.acquire("b", true).is_err());
}
