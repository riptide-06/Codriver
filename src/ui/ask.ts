import type { Question } from '../shared/types';
import { $, cod } from './cod';

let id = 0;
cod.on<Question>('question', (q) => {
  id = q.id;
  $('#t').textContent = q.title;
  $('#d').textContent = q.detail;
});
$('#yes').addEventListener('click', () => cod.send('answer', { id, yes: true }));
$('#no').addEventListener('click', () => cod.send('answer', { id, yes: false }));
