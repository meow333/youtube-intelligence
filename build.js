import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('dist', { recursive: true });
for (const file of ['index.html', 'styles.css', 'app.js', 'query.js']) {
  copyFileSync(file, 'dist/' + file);
}
