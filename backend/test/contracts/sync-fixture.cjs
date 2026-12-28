const fs = require('node:fs');
const { answer } = require('./external-fetch.cjs');
function metadata(url, body) {
  fs.appendFileSync('/fixture/requests', url.pathname + '\n');
  if (url.pathname === '/3/find/tt0000003')
    return Response.json({
      movie_results: [],
      tv_results: [{ id: 3, name: 'East', first_air_date: '2022-01-01' }],
    });
  return answer(url, body);
}
function image(url) {
  const poster = /poster|north/.test(url.pathname);
  const name =
    (url.hostname === 'shikimori.io' ? 'anime' : 'movie') + (poster ? 'poster' : 'backdrop');
  return {
    bytes: fs.readFileSync('/fixture/' + name),
    contentType: poster ? 'image/jpeg' : 'image/png',
    sourceUrl: url.href,
  };
}
module.exports = { metadata, image };
if (require.main === module) {
  const path = require.resolve('../../src/media/catalog/editorial-catalog.manifest.json');
  require(path);
  require.cache[path].exports = JSON.parse(fs.readFileSync('/fixture/manifest.json'));
  global.fetch = async (input, init = {}) =>
    metadata(new URL(input.url ?? input), init.body ? JSON.parse(init.body) : undefined);
  const { MediaAssetDownloader } = require('../../src/media/assets/media-asset-downloader');
  MediaAssetDownloader.prototype.download = async (src) => image(new URL(src));
  require('../../src/scripts/sync-editorial-catalog');
}
