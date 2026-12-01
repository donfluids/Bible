// Manglish search keys for the Malayalam Bibles (scripts/build-db.mjs). src/manglish.ts is
// plain TypeScript that Node 22 runs with its types stripped.
import { manglish, manglishKey } from '../../src/manglish.ts';

/**
 * The Malayalam Bibles' verses as Manglish search keys (src/manglish.ts), so a search typed in
 * English letters ("nithyajeevan") finds them with one LIKE instead of spelling out every verse
 * on the phone.
 */
export function addManglishKeys(db) {
  db.exec(`CREATE TABLE manglish_keys(translation TEXT NOT NULL, book INTEGER NOT NULL, chapter INTEGER NOT NULL, verse INTEGER NOT NULL,
                        key TEXT NOT NULL, PRIMARY KEY(translation, book, chapter, verse)) WITHOUT ROWID;`);
  const ids = ['MAL', 'IRV', 'OMCV'];
  const insert = db.prepare('INSERT INTO manglish_keys VALUES (?, ?, ?, ?, ?)');
  let n = 0;
  db.exec('BEGIN');
  for (const id of ids) {
    for (const v of db.prepare('SELECT book, chapter, verse, text FROM verses WHERE translation = ? AND omitted = 0').iterate(id)) {
      insert.run(id, v.book, v.chapter, v.verse, manglishKey(manglish(v.text)).key);
      n++;
    }
  }
  db.exec('COMMIT');
  return n;
}
