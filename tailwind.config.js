/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './index.html',
    './app.js',
    './src/**/*.js',
    './sensory-engine.js',
    './icons.js',
    './generate-seo.mjs'
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        butter: {
          DEFAULT: '#F6D978',
          hover: '#EBC858',
          deep: '#E6C04D',
          soft: '#FDF7DF',
          ink: '#6A5308'
        },
        canvas: '#FAF9F5',
        ink: '#222222',
        muted: '#858585',
        warmborder: '#EAE8E1'
      },
      fontFamily: {
        display: ['"Plus Jakarta Sans"', 'sans-serif'],
        sans: ['"Inter"', 'sans-serif']
      },
      boxShadow: {
        editorial: '0 2px 14px -2px rgba(34, 34, 34, 0.05), 0 1px 3px 0 rgba(34, 34, 34, 0.04)',
        float: '0 14px 36px -6px rgba(34, 34, 34, 0.12)'
      }
    }
  },
  plugins: []
};
