const sharp = require('sharp');
const { createHash } = require('node:crypto');
const { writeFileSync } = require('node:fs');
sharp({ create: { width: 720, height: 1080, channels: 3, background: '#3487ca' } })
  .jpeg()
  .toBuffer()
  .then((bytes) => {
    const key = createHash('sha256').update(bytes).digest('hex') + '.jpg';
    writeFileSync('/fixture/media/posters/' + key, bytes);
    console.log(key);
  });
