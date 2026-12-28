const { createApp } = require('./app');
const { readDB } = require('./db');
const suspender = require('./services/suspender');

const PORT = process.env.PORT || 4000;
const app = createApp();

readDB(); // ensures seed data exists on first boot

app.listen(PORT, '0.0.0.0', () => {
  console.log(`ISP Arena API running on http://0.0.0.0:${PORT}`);
});

/**
 * Background suspension/reconnection scheduler.
 *
 * The interval is opt-out via AUTOMATION_INTERVAL_MINUTES=0. Each tick re-reads
 * settings.automation, so an operator can enable/disable automation from the UI
 * without restarting the process. Overlapping ticks are impossible.
 */
const intervalMinutes = Number(process.env.AUTOMATION_INTERVAL_MINUTES ?? 60);

if (process.env.NODE_ENV !== 'test' && intervalMinutes > 0) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const summary = await suspender.run({ actor: 'scheduler' });
      if (summary.suspended.length || summary.reactivated.length || summary.errors.length) {
        console.log(`[automation] suspended=${summary.suspended.length} reactivated=${summary.reactivated.length} errors=${summary.errors.length}`);
      }
    } catch (err) {
      console.error(`[automation] cycle failed: ${err.message}`);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMinutes * 60_000);
  timer.unref();
  console.log(`Automation scheduler armed — every ${intervalMinutes} minute(s) (set AUTOMATION_INTERVAL_MINUTES=0 to disable)`);
}
