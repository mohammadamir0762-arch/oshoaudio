export const CONFIG = {
  siteName: 'Discourse Library',
  // The site's public address. Used for search-engine links, the sitemap and link previews.
  // Change it if you move to your own domain.
  siteUrl: 'https://oshoaudio.vercel.app',
  source: 'https://oshoworld.com',

  // What the Download buttons do:
  //   'direct' → link straight to the MP3 file on oshoworld.com
  //   'page'   → open that discourse's page on oshoworld.com and use their
  //              own Download button (which asks visitors to log in)
  downloadMode: 'direct',

  pageSize: 60,
  speeds: [0.75, 1, 1.25, 1.5, 1.75, 2], // choices in the playback-speed menu

  // Optional Google sign-in, so progress follows a visitor across devices (see README → "Google sign-in").
  // Paste your Firebase web app's config here. While apiKey is empty, the site runs without
  // accounts and progress is kept in each visitor's browser.
  // These values are meant to be public. The Firestore security rules protect the data.
  firebase: {
    apiKey: 'AIzaSyBfNhaldYS5Dpdhy9JoV6PTfW_nVia49iY',
    authDomain: 'oshoaudio-63f0f.firebaseapp.com',
    projectId: 'oshoaudio-63f0f',
    storageBucket: 'oshoaudio-63f0f.firebasestorage.app',
    messagingSenderId: '246671647803',
    appId: '1:246671647803:web:60b041c6049eb44a6d281e',
  },
};
