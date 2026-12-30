// A stand-in for a speech model that can't load the first few times (FLAKY_FAILS), like a file Windows still has locked.
let left = Number(process.env.FLAKY_FAILS || 0), tries = 0;
process.on('message', m => {
  tries++;
  if (m.load && left-- > 0) return process.send({ id: m.id, error: 'system error number 13' });
  process.send({ id: m.id, ok: true, tries });
});
process.on('disconnect', () => process.exit(0));
setTimeout(() => process.exit(0), 8000); // never outlive a test that failed
