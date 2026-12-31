/** Tailwind build config for the self-hosted css/tailwind.css.
 *  Rebuild after adding/removing utility classes anywhere in the site:
 *    npx tailwindcss@3.4.17 -c tailwind.config.js -i css/tailwind-input.css -o css/tailwind.css --minify
 *  (css/tailwind-input.css is just the three @tailwind directives.)
 *  No theme extensions: the site themes via CSS variables in css/styles.css,
 *  and .font-hand is a hand-written class there, not a Tailwind utility. */
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './admin.html', './js/**/*.js'],
  theme: { extend: {} },
  plugins: [],
};
