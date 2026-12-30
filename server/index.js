const { createApp } = require('./app');
const { readDB } = require('./db');
const suspender = require('./services/suspender');
const workflowScheduler = require('./services/workflow-scheduler');

const PORT = process.env.PORT || 4000;
const app = createApp();

readDB(); // ensures seed data exists on first boot

const server = app.listen(PORT, '0.0.0.0', () => {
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
let timer = null;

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
  timer = setInterval(tick, intervalMinutes * 60_000);
  timer.unref();
  console.log(`Automation scheduler armed — every ${intervalMinutes} minute(s) (set AUTOMATION_INTERVAL_MINUTES=0 to disable)`);
}

// Workflow evaluation is independently opt-in. It shares the proposal-only
// engine and is stopped with the same graceful shutdown as suspension automation.
const workflowRuntime = process.env.NODE_ENV !== 'test'
  ? workflowScheduler.startWorkflowScheduler()
  : { stop() {} };

/**
 * Graceful shutdown: stop accepting connections, let in-flight requests finish,
 * then exit. A second signal or a 10s deadline forces termination so deploys and
 * restarts never hang.
 */
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) process.exit(1);
  shuttingDown = true;
  if (timer) clearInterval(timer);
  workflowRuntime.stop();
  console.log(`${signal} received — shutting down gracefully…`);
  const force = setTimeout(() => {
    console.error('Shutdown deadline reached, exiting forcefully.');
    process.exit(1);
  }, 10_000);
  force.unref();
  server.close((err) => {
    clearTimeout(force);
    if (err) {
      console.error('Error while closing server:', err.message);
      process.exit(1);
    }
    console.log('HTTP server closed. Bye.');
    process.exit(0);
  });
  server.closeIdleConnections?.();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
