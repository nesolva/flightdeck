// Replacing a file by rename. Windows refuses it for a moment while someone else has the old file open (a reader, an
// antivirus), so it is tried again there; elsewhere the first try decides.
import fs from 'node:fs';

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const PAUSE = new Int32Array(new SharedArrayBuffer(4));

export function replaceFile(temp, file, { platform = process.platform, tries = 10, pauseMs = 20 } = {}) {
  for (let left = platform === 'win32' ? tries : 1; ; left -= 1) {
    try {
      fs.renameSync(temp, file);
      return;
    } catch (error) {
      if (left <= 1 || !BUSY.has(error.code)) throw error;
      Atomics.wait(PAUSE, 0, 0, pauseMs);
    }
  }
}
