const { createApp } = require('./app');
const { readDB } = require('./db');

const PORT = process.env.PORT || 4000;
const app = createApp();

readDB(); // ensures seed data exists on first boot

app.listen(PORT, '0.0.0.0', () => {
  console.log(`ISP Arena API running on http://0.0.0.0:${PORT}`);
});
