export const sponsorFrames = {
  gold: {
    label: 'Золото',
    edge: '#956025',
    background: [
      'radial-gradient(ellipse at 25% 12%, #fffbed 0%, #fff0b87a 11%, transparent 30%)',
      'repeating-conic-gradient(from 15deg, #fff8dc55 0deg 1deg, transparent 1deg 7deg, #50230035 7deg 8deg, transparent 8deg 12deg)',
      'conic-gradient(from -42deg, #e1a34b, #fff1b1 42deg, #bc772d 99deg, #805023 137deg, #ffe1a0 190deg, #dfa24b 230deg, #9a622f 278deg, #f8d98a 338deg, #e1a34b)',
    ].join(', '),
  },
  aurora: {
    label: 'Сияние',
    edge: '#6c65a5',
    background: [
      'radial-gradient(ellipse at 15% 23%, #f6fff8 0%, #d2fff5b3 6%, transparent 22%)',
      'radial-gradient(ellipse at 88% 73%, #fff4f8 0%, #eccbff8c 7%, transparent 22%)',
      'conic-gradient(from -38deg, #aaeee3, #ebfff9 32deg, #84b5e3 82deg, #7165a6 132deg, #e2b9ee 175deg, #bb98e7 220deg, #5c71b2 263deg, #63c5c6 312deg, #aaeee3)',
    ].join(', '),
  },
  ruby: {
    label: 'Рубин',
    edge: '#7c2343',
    background: [
      'repeating-conic-gradient(from 10deg, #ffe1e85e 0deg 3deg, transparent 3deg 14deg, #32051970 14deg 23deg, transparent 23deg 30deg)',
      'conic-gradient(from -35deg, #f49bb0, #ffe1df 25deg, #d04c71 66deg, #8b193e 105deg, #58152c 142deg, #c83962 178deg, #f598a9 218deg, #ae2e54 257deg, #751b3a 301deg, #f49bb0)',
    ].join(', '),
  },
  neon: {
    label: 'Неон',
    edge: '#657aff',
    background:
      'conic-gradient(from 25deg, #24cfdb, #282174 110deg, #f048c8 185deg, #2d216c 280deg, #24cfdb)',
  },
};

export type SponsorFrame = keyof typeof sponsorFrames;
