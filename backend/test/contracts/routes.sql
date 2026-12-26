create extension pg_stat_statements;

insert into media_works (media_ref, slug, type, redirect_media_ref) values
('old', 'old-slug', 'series', 'middle'),
('middle', 'middle-slug', 'movie', 'work_00000000-0000-4000-8000-000000000001'),
('loop-a', 'loop-first', 'series', 'loop-b'),
('loop-b', 'loop-second', 'series', 'loop-a'),
('broken', 'gone', 'movie', 'absent'),
('bare', 'tmdb:0', 'movie', null),
('shadow', 'tmdb:77', 'movie', null);

insert into media_work_aliases (namespace, value, media_ref) values
('tvdb', '5', 'old'), ('tmdb', '77', 'middle'),
('wikidata', 'Q7', 'work_00000000-0000-4000-8000-000000000001'),
('myAnimeList', '9', 'work_00000000-0000-4000-8000-000000000001'),
('worldArt', '8', 'work_00000000-0000-4000-8000-000000000001'),
('kinopoisk', repeat('9',128), 'work_00000000-0000-4000-8000-000000000001'),
('shikimori', '12', 'work_00000000-0000-4000-8000-000000000001');
