// The public timeline's rows. Reading the ideas is ideas-read.ts, which the home pages use too. Keep
// @supabase/supabase-js out of this module: the timeline page bundles everything imported here.
import { htmlLanguage, type Locale } from '../i18n';
import { ideaDate, ideaText, type Idea } from './ideas-read';

export { fetchPublishedIdeas, ideaColumns, ideasEndpoint, type Idea, type IdeasEndpoint } from './ideas-read';

export function ideaRow(idea: Idea, locale: Locale, originalLabel?: string) {
  const row = document.createElement('li');
  const date = document.createElement('time');
  const { datetime, label } = ideaDate(idea, htmlLanguage(locale));
  date.dateTime = datetime;
  date.textContent = label;
  const { text, original } = ideaText(idea, locale);
  const body = document.createElement('p');
  body.textContent = text;
  body.dir = 'auto';
  if (original) body.lang = 'zh-CN';
  row.append(date, body);
  if (original && originalLabel) {
    const note = document.createElement('span');
    note.className = 'ideas-original';
    note.textContent = originalLabel;
    row.append(note);
  }
  return row;
}
