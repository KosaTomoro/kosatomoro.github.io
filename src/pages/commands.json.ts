import { copy, type Locale } from '../i18n';
import sheet from '../styles/command-palette.css?url&no-inline';

// Keep the dialog's strings and stylesheet off the initial page, including the home page.
function labels(locale: Locale) {
  const t = copy(locale);
  return {
    prompt: t.commandPrompt, close: t.closeCommands, help: t.commandHelp, language: t.commandLanguage,
    post: t.postResult, fact: t.factResult, failure: t.commandFailure, none: t.searchNone, searching: t.searching,
  };
}

export function GET() {
  return Response.json({ sheet, en: labels('en'), zh: labels('zh') });
}
