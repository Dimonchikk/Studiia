"use strict";

// What to do when a service says no. An error carries `kind`, set where the answer of the service is read:
//   "limit"  — a limit is used up (per hour, per day): wait for it to renew and go on with the same work;
//   "wait"   — too many requests, an overloaded server, no internet: wait a little and go on;
//   "money"  — nothing left on the balance, "access" — a key or a sign-in is refused: only a person can help, stop.
//   "content" — this very prompt is refused: no use waiting.
// No kind: something about this one picture or line; the work goes on without it and comes back to it later.

const dns = require("dns/promises");

const times = { minute: 60000 }; // tests make it shorter

const STEPS = [1, 2, 5, 10, 15]; // minutes between tries, the last one repeats
const PATIENCE = { wait: 3 * 60, limit: 26 * 60 }; // minutes of waiting without one success before giving up

// Is there internet at all? Some helpers (a browser, the voice program) only say "it did not work".
const net = {
  async online() {
    const resolver = new dns.Resolver({ timeout: 3000, tries: 2 });
    const tries = ["google.com", "cloudflare.com"].map((name) => resolver.resolve4(name));
    return Promise.any(tries).then(() => true, () => false);
  }
};

const needsPerson = (error) => Boolean(error && (error.kind === "money" || error.kind === "access"));

function withKind(error, kind, extra = {}) {
  if (kind) error.kind = kind;
  return Object.assign(error, extra);
}

class Patience {
  // onPause({ until, reason }) when a pause begins, onPause(null) when it is over.
  constructor({ signal, log = () => {}, onPause = () => {} } = {}) {
    Object.assign(this, { signal, log, onPause, until: 0, step: 0, waited: 0, wakers: new Set() });
  }

  async sleep(ms) {
    const end = Date.now() + ms;
    this.skip = false;
    while (Date.now() < end && !this.skip && !(this.signal && this.signal.aborted)) {
      // Short naps: after the computer slept the clock is right again at once.
      await new Promise((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          this.wakers.delete(wake);
          if (this.signal) this.signal.removeEventListener("abort", wake);
          resolve();
        };
        const timer = setTimeout(wake, Math.min(20000, Math.max(1, end - Date.now())));
        this.wakers.add(wake);
        if (this.signal) this.signal.addEventListener("abort", wake, { once: true });
      });
    }
  }

  // Everybody who works waits here while there is a pause.
  async pass() {
    while (this.until > Date.now()) {
      const until = this.until;
      await this.sleep(until - Date.now());
      if (this.signal && this.signal.aborted) return;
      if (this.skip || this.until <= Date.now()) {
        if (this.until) {
          this.until = 0;
          this.onPause(null);
          this.log("Пауза закінчилась — продовжую з того самого місця.");
        }
      }
    }
  }

  // «Продовжити зараз».
  resume() {
    this.skip = true;
    for (const wake of [...this.wakers]) wake();
  }

  ok() {
    this.step = 0;
    this.waited = 0;
  }

  // Begins a pause. False: waited long enough already, this error has to be taken as final.
  hold(error) {
    const now = Date.now();
    if (this.until > now) return true; // somebody has already begun it
    const limit = error.kind === "limit";
    let ms;
    if (error.until > now) ms = error.until - now;
    else if (error.retryAfterMs > 0) ms = Math.max(error.retryAfterMs, times.minute / 2);
    else if (limit) ms = 60 * times.minute;
    else ms = STEPS[Math.min(this.step, STEPS.length - 1)] * times.minute;
    if (this.waited + ms > (limit ? PATIENCE.limit : PATIENCE.wait) * times.minute) return false;
    this.step += 1;
    this.waited += ms;
    this.until = now + ms;
    this.log(`Пауза до ${new Date(this.until).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" })}: ${error.message}`);
    this.onPause({ until: this.until, reason: error.message });
    return true;
  }

  // One request that is repeated after every pause.
  async run(work) {
    for (;;) {
      await this.pass();
      if (this.signal && this.signal.aborted) throw new Error("Зупинено.");
      try {
        const result = await work();
        this.ok();
        return result;
      } catch (error) {
        if (this.signal && this.signal.aborted) throw error;
        if ((error.kind !== "wait" && error.kind !== "limit") || !this.hold(error)) throw error;
      }
    }
  }
}

module.exports = { Patience, needsPerson, withKind, times, net };
