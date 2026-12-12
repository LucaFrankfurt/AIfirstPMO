import type { WrittenLanguage } from '@kolibri/shared';

/**
 * Which language a visitor writes in — one of the app's three, or one of the
 * few more the model is told of — or null, when the words do not say.
 *
 * The prompt has always told the model to answer in the visitor's language,
 * and on a knowledge base that mixes languages it did not always: measured on
 * a live instance on 21 November 2026, a visitor's English question about
 * prices was answered in German, with a German page and a German greeting in
 * front of it. So the language is now decided here and said to the model as a
 * fact, and the same answer picks the language of the line a visitor is left
 * with when the model hands over without one.
 *
 * Counted, not guessed: words that are unambiguous in one language and do not
 * occur in the others as everyday words. "was", "die", "a", "an", "son"
 * are left out on purpose — each is common in two of them. A line too short
 * to hold one of these words is undecided, and undecided means the model
 * decides, exactly as before this existed.
 */
export type VisitorLanguage = 'en' | 'de' | 'fr';

/**
 * The languages the model is told a visitor writes in: the app's three, and a
 * few more that a live instance's visitors write, which it has no screens in.
 * The list itself is `WRITTEN_LANGUAGES` in shared, because a widget's terms
 * are kept by these same languages and its settings form has to know them.
 *
 * Only the app's three were named, and a line in any other language left the
 * model to the rule — which a smaller model kept less well: measured on the
 * live instance on 1 December 2026 with claude-haiku-5.5, a question asked in
 * Turkish was answered in German, and formally, against the widget's own
 * rules. Named, the language is a fact said outside the fence, as German is.
 *
 * Thai by its script, which only Thai is written in — and which has no spaces
 * between words, so no list of words would find it. Not Cyrillic or Arabic:
 * a line in either is plainly not German, and its script alone does not say
 * which language it is.
 */
export type { WrittenLanguage };

const WORDS: Record<WrittenLanguage, string[]> = {
  en: [
    'the', 'and', 'is', 'are', 'you', 'your', 'my', 'it', 'to', 'of', 'for', 'with', 'how', 'what', 'when',
    'where', 'why', 'can', 'could', 'do', 'does', 'have', 'there', 'this', 'please', 'thanks', 'hello', 'hi',
    'much', 'cost', 'need', 'want', 'would', 'should',
  ],
  de: [
    'der', 'das', 'und', 'ist', 'sind', 'ich', 'mein', 'meine', 'wie', 'wann', 'wo', 'warum', 'kann', 'können',
    'habe', 'hat', 'nicht', 'mit', 'für', 'ein', 'eine', 'ihr', 'euch', 'bitte', 'danke', 'hallo', 'gibt', 'es',
    'auf', 'zu', 'kostet', 'kosten', 'welche', 'welcher', 'wir', 'uns', 'sie', 'mir', 'mich', 'noch',
    'wenn', 'einen', 'einem', 'dem',
  ],
  fr: [
    'le', 'la', 'les', 'et', 'est', 'je', 'mon', 'ma', 'mes', 'vous', 'votre', 'comment', 'quand', 'où',
    'pourquoi', 'peux', 'pouvez', 'avec', 'pour', 'un', 'une', 'des', 'bonjour', 'merci', 'il', 'pas', 'ne',
    'combien', 'coûte', 'quel', 'quelle', 'nous', 'sur', 'dans',
  ],
  // Each list leaves out what is an everyday word of another here: Turkish
  // "ne" is French, Dutch "en" and "is", Italian "il" and "non", Spanish "es".
  tr: [
    've', 'bir', 'bu', 'için', 'nasıl', 'nedir', 'mi', 'mı', 'mu', 'mü', 'var', 'yok', 'ben', 'benim', 'sen',
    'siz', 'evet', 'hayır', 'merhaba', 'teşekkürler', 'lütfen', 'randevu', 'fiyat', 'değil', 'ile', 'nerede',
    'neden', 'kadar', 'çok', 'daha', 'türkçe',
  ],
  es: [
    'el', 'los', 'las', 'y', 'cómo', 'qué', 'por', 'favor', 'hola', 'gracias', 'puedo', 'precio', 'cita',
    'cuánto', 'cuándo', 'dónde', 'mi', 'tengo', 'está', 'para', 'servicio', 'español',
  ],
  it: [
    'gli', 'che', 'come', 'sono', 'grazie', 'ciao', 'buongiorno', 'prezzo', 'appuntamento', 'perché', 'quanto',
    'della', 'nel', 'di', 'servizio', 'cambiare', 'italiano',
  ],
  pl: [
    'jest', 'się', 'nie', 'jak', 'czy', 'mogę', 'dziękuję', 'proszę', 'dzień', 'dobry', 'cena', 'wizyta', 'na',
    'mój', 'moja', 'polsku',
  ],
  nl: [
    'het', 'een', 'ik', 'niet', 'hoe', 'wat', 'waar', 'kan', 'mijn', 'zijn', 'bedankt', 'alstublieft', 'prijs',
    'afspraak', 'van', 'graag', 'dienst', 'nederlands',
  ],
  pt: [
    'não', 'você', 'obrigado', 'obrigada', 'olá', 'preço', 'um', 'uma', 'meu', 'minha', 'serviço', 'agendamento',
    'português',
  ],
  // Found by its letters below: Thai writes no spaces between words.
  th: [],
};

/** Letters that belong to one language here, worth a word each. */
const LETTERS: [WrittenLanguage, RegExp][] = [
  ['de', /[äöüß]/g], ['fr', /[éèêàçùœ]/g],
  ['tr', /[ğşı]/g], ['es', /[ñ¿¡]/g], ['pl', /[ąćęłńśźż]/g], ['pt', /[ãõ]/g],
  ['th', /[\u0E00-\u0E7F]/g],
];

function scores(text: string): Record<WrittenLanguage, number> {
  const lower = String(text).toLowerCase();
  const words = lower.match(/[\p{L}']+/gu) ?? [];
  const out = Object.fromEntries(Object.keys(WORDS).map((language) => [language, 0])) as Record<WrittenLanguage, number>;
  for (const word of words) {
    for (const language of Object.keys(WORDS) as WrittenLanguage[]) {
      if (WORDS[language].includes(word)) out[language] += 1;
    }
  }
  for (const [language, pattern] of LETTERS) out[language] += (lower.match(pattern) ?? []).length;
  return out;
}

/** The language with the most, if it has more than any other; otherwise null. */
function winner(counted: Record<WrittenLanguage, number>): WrittenLanguage | null {
  const ranked = (Object.entries(counted) as [WrittenLanguage, number][]).sort((a, b) => b[1] - a[1]);
  return ranked[0][1] > 0 && ranked[0][1] > ranked[1][1] ? ranked[0][0] : null;
}

/** The language a visitor writes in, newest line first — any of those the model is told of. */
export function writtenLanguage(newestFirst: string[]): WrittenLanguage | null {
  const lines = newestFirst.map((line) => String(line ?? '')).filter((line) => line.trim());
  if (!lines.length) return null;
  return winner(scores(lines[0])) ?? winner(scores(lines.slice(0, 3).join(' ')));
}

const APP: WrittenLanguage[] = ['en', 'de', 'fr'];

/**
 * The language of a visitor's lines, newest first.
 *
 * The newest line decides when it can — somebody who switches language is
 * answered in the one they switched to — and the few before it are asked only
 * when it cannot, a "ok?" or a "thanks" being nobody's language.
 */
export function visitorLanguage(newestFirst: string[]): VisitorLanguage | null {
  // One of the app's own, for what the app writes itself — the hand-over
  // line, an email. Another language is no answer here: the instance's own
  // language stands in, as it always did for a line nobody could place.
  const written = writtenLanguage(newestFirst);
  return written && APP.includes(written) ? written as VisitorLanguage : null;
}

/** The language's name as the prompt says it. */
export const LANGUAGE_NAMES: Record<WrittenLanguage, string> = {
  en: 'English', de: 'German', fr: 'French', tr: 'Turkish', es: 'Spanish', it: 'Italian', pl: 'Polish', nl: 'Dutch', pt: 'Portuguese',
  th: 'Thai',
};
