/**
 * Turns uneven frame times into a whole number of equal simulation steps.
 * A slow frame owes several steps. Past maxSteps the rest of the time is
 * dropped, so the simulation runs slow instead of taking ever longer frames.
 */
export function createFixedStep({step = 1 / 60, maxSteps = 4} = {}) {
  let owed = 0;
  return {
    step,
    /** How many steps to run after `seconds` of real time. */
    take(seconds) {
      owed += Math.max(0, seconds);
      const due = Math.floor(owed / step + 1e-6);
      if (due > maxSteps) {
        owed = 0;
        return maxSteps;
      }
      owed = Math.max(0, owed - due * step);
      return due;
    }
  };
}
