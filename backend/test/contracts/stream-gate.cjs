module.exports = (url) => {
  if (url.hostname === 'apicollaps.cc') return '/fixture/collaps';
  if (url.hostname === 'plapi.cdnvideohub.com')
    return url.pathname.endsWith('/56') ? '/fixture/second' : '/fixture/hold';
};
