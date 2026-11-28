// Driver: baca semua case dari /input/cases.json, jawab tiap case
// sendiri-sendiri dengan run() dari solve.js, tulis jawabannya
// berurutan ke /output/answers.json. Di luar container, direktori
// input/output bisa diganti lewat MAKEFUN_INPUT_DIR dan
// MAKEFUN_OUTPUT_DIR. Node 22 menjalankan TypeScript ini apa adanya.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

// Matikan incremental marking V8 sebelum solve.js dimuat, supaya
// seluruh kerja diff berjalan di bawah pengaturan yang sama.
setFlagsFromString('--no-incremental-marking');

/** run() dari solve.js, dimuat lewat URL-nya (modul .js tanpa tipe). */
const { run } = (await import(new URL('./solve.js', import.meta.url).href)) as {
  run: (input: unknown) => unknown;
};

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const cases = JSON.parse(readFileSync(join(INPUT_DIR, 'cases.json'), 'utf8')) as {
  id: string;
  input: unknown;
}[];
const answers: unknown[] = [];
for (const c of cases) answers.push(run(c.input));
writeFileSync(join(OUTPUT_DIR, 'answers.json'), JSON.stringify(answers));
