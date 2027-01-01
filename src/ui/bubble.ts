import { $, cod } from './cod';

const said = $('#said');
cod.on<string>('bubble', (text) => {
  said.textContent = text;
  // While it is still talking, keep the newest words in view.
  said.scrollTop = said.scrollHeight;
});
