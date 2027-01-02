// server.js imports this straight after dotenv, ahead of everything else, so a
// missing PGPASSWORD stops the process before the rest of the app is run.
// No default password: a missing one is a deployment error, not a cue to fall
// back to the well-known dev credential (#920).
if (!process.env.PGPASSWORD) {
  throw new Error('FATAL: PGPASSWORD is not set. Set it in the rotv environment file and restart.');
}
