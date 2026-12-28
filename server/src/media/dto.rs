use super::*;
use indexmap::IndexSet;
pub(super) fn compact(mut value: Value) -> Value {
    value.as_object_mut().unwrap().retain(|_, v| !v.is_null());
    value
}
fn strings(list: &[String]) -> Vec<&str> {
    list.iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<IndexSet<_>>()
        .into_iter()
        .collect()
}
pub(super) fn allowed(u: &Url) -> bool {
    let prefixes: &[&str] = match u.host_str().unwrap_or_default() {
        "image.tmdb.org" | "media.themoviedb.org" => &["/t/p/"],
        "shikimori.io" | "shikimori.one" => &[
            "/uploads/poster/",
            "/uploads/person/",
            "/uploads/character/",
            "/system/animes/",
            "/system/mangas/",
            "/system/people/",
            "/system/characters/",
            "/system/screenshots/",
        ],
        "s4.anilist.co" | "cdn.anilist.co" => &["/file/anilistcdn/"],
        "images.metahub.space" => &["/poster/", "/background/", "/logo/"],
        "static.tvmaze.com" => &["/uploads/images/"],
        "m.media-amazon.com" => &["/images/M/"],
        _ => return false,
    };
    u.scheme() == "https"
        && u.port().is_none()
        && policy::valid(u)
        && prefixes.iter().any(|p| u.path().starts_with(p))
}
impl App {
    pub(super) fn image(&self, src: Option<&str>) -> Option<Value> {
        let src = src?;
        if let Ok(url) = Url::parse(src) {
            if url
                .path()
                .to_ascii_lowercase()
                .ends_with("/assets/globals/missing_original.jpg")
            {
                return None;
            }
            if self.service.transport.network.proxy_enabled()
                && src.encode_utf16().count() <= 2048
                && allowed(&url)
            {
                let query = url::form_urlencoded::Serializer::new(String::new())
                    .append_pair("url", url.as_str())
                    .finish();
                return Some(json!({"url":format!("/api/v1/media/artwork/external?{query}")}));
            }
        }
        Some(json!({"url":src}))
    }
    pub(super) fn summary(&self, m: &Metadata, route: &MediaRoute) -> Value {
        let mut card = Self::card(m, route);
        if let Some(poster) = self.image(m.fields.poster.as_deref()) {
            card["poster"] = poster;
        }
        if let Some(backdrop) = self.image(m.fields.backdrop.as_deref()) {
            card["backdrop"] = backdrop;
        }
        card
    }

    pub(super) fn card(m: &Metadata, route: &MediaRoute) -> Value {
        let i = &m.item;
        let f = &m.fields;
        let rating = f
            .ratings
            .iter()
            .min_by_key(|r| match r.source {
                "kinopoisk" => 0,
                "imdb" => 1,
                _ => 2,
            })
            .filter(|r| r.max > 0. && r.max.is_finite() && r.value.is_finite())
            .map(
                |r| json!({"value":((r.value/r.max*10.).clamp(0.,10.)*10.).round()/10.,"scale":10}),
            );
        // The engine localizes Animation to the plural. Russian TMDB detail
        // cards use the singular in the existing public contract.
        let genres: Vec<_> = strings(&f.genres)
            .into_iter()
            .map(|name| match name {
                "Мультфильмы" if i.provider == "tmdb-official" => "Мультфильм",
                _ => name,
            })
            .collect();
        compact(json!({
            "mediaRef": route.media_ref, "slug": route.slug, "type": i.r#type,
            "title": i.title, "originalTitle": i.original_title, "year": i.year,
            "shortDescription": f.short_description.as_ref().or(f.description.as_ref()),
            "genres": genres, "rating": rating
        }))
    }

    fn season(&self, s: &Value) -> Value {
        let episodes: Vec<_> = s["episodes"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|e| {
                compact(json!({
                    "seasonNumber": e["seasonNumber"], "episodeNumber": e["episodeNumber"],
                    "absoluteEpisodeNumber": e["absoluteNumber"], "title": e["title"],
                    "description": e["description"], "releaseDate": e["releaseDate"],
                    "runtimeMinutes": e["runtimeMinutes"], "still": self.image(e["still"].as_str())
                }))
            })
            .collect();
        compact(json!({
            "number": s["number"], "title": s["title"], "description": s["description"],
            "releaseDate": s["releaseDate"], "poster": self.image(s["poster"].as_str()),
            "episodesCount": s["episodesCount"], "episodes": episodes
        }))
    }

    pub(super) fn extend_details(&self, out: &mut Value, m: &Metadata) -> Result<(), Problem> {
        let f = &m.fields;
        let persons: Vec<_> = f
            .persons
            .iter()
            .map(|p| {
                compact(json!({
                    "name": p["person"]["name"], "originalName": p["person"]["originalName"],
                    "photo": self.image(p["person"]["photo"].as_str()), "roles": p["roles"],
                    "characterName": p["characterName"]
                }))
            })
            .collect();
        let mut fields = json!({
            "description": f.description.as_ref().or(f.short_description.as_ref()),
            "releaseDate": f.release_date, "status": f.status, "runtimeMinutes": f.runtime_minutes,
            "countries": strings(&f.countries), "languages": strings(&f.languages), "persons": persons
        });
        match m.item.r#type {
            MediaType::Movie => (),
            MediaType::Series => {
                fields["seasons"] =
                    Value::Array(f.seasons.iter().map(|s| self.season(s)).collect());
                fields["episodesCount"] = json!(f.episodes_count);
                fields["seasonsCount"] = json!(f.seasons_count);
            }
            MediaType::Anime => {
                if *m.anime_episodes().end() > 10000 {
                    return Err(PROVIDERS);
                }
                fields["episodes"] = Value::Array(
                    m.anime_episodes()
                        .map(|n| json!({"episodeNumber":n,"absoluteEpisodeNumber":n}))
                        .collect(),
                );
                fields["episodesCount"] = json!(f.episodes_count);
                fields["animeKind"] = json!(f.anime_kind);
                fields["airedOn"] = json!(f.release_date);
                fields["releasedOn"] = json!(f.released_on);
                fields["ageRating"] = json!(f.age_rating);
            }
        }
        out.as_object_mut()
            .unwrap()
            .append(compact(fields).as_object_mut().unwrap());
        Ok(())
    }
}
