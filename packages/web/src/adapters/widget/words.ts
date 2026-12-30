/**
 * The visitor's words: about sixty of them, in the three languages the app speaks.
 *
 * Not the app's catalogue, on purpose. That is three thousand strings for
 * screens a visitor will never see, and it was most of what this page
 * downloaded on the first click. The words a visitor shares with the app's own
 * threads are copies, and `widget-words.test.ts` holds them to the app's
 * wording, so a change to one that does not reach the other fails rather than
 * drifts.
 */
import type { ThreadWords } from '../../kernel/design-system/conversation';

const CATALOGUE = {
  en: {
    assistant: 'AI assistant',
    aiNotice: 'An AI assistant answers first. A person takes over whenever you ask.',
    aiSees: 'It sees from your account: {fields}.',
    aiPictures: 'Pictures you send go to it as well.',
    sources: 'From',
    person: 'Talk to a person',
    personComing: 'A person from the team will answer here.',
    resolve: 'Mark as resolved',
    done: 'Done',
    resolvedNotice: 'This chat is resolved. Write again to reopen it.',
    newChat: 'Start a new chat',
    earlier: 'Earlier chats',
    back: 'Back to the chat',
    stillOpen: 'Open',
    thisChat: 'This chat',
    noMessages: 'No messages yet',
    unread: 'Unread',
    welcome: 'Hi! How can we help?',
    connecting: 'Connecting…',
    unavailable: 'This chat is not available right now.',
    notSignedIn: 'Sign in on the site to chat with us.',
    ended: 'The chat session ended. Reopen the chat to continue.',
    email: 'Email',
    replyByEmail: 'We answer here — and by email if you have left.',
    sendFailed: 'Not sent.',
    retry: 'Try again',
    uploadFailed: 'The picture could not be sent.',
    close: 'Close chat',
    team: 'Team',
    sending: 'Sending…',
    seen: 'Seen',
    typing: 'Somebody is typing',
    attach: 'Add a picture',
    placeholder: 'Write a message…',
    send: 'Send',
    today: 'Today',
    yesterday: 'Yesterday',
    actions: 'What to do with this message',
    typingNamed: '{name} is typing',
    chartTable: 'The same numbers as a table',
    expand: 'Full screen',
    collapse: 'Exit full screen',
    home: 'Back to the start',
    askHere: 'Ask your question',
    often: 'Often asked',
    allChats: 'All chats',
    more: 'More',
    helped: 'That helped',
    dismiss: 'Dismiss',
    joined: '{name} joined',
    hereOne: '{names} is here.',
    hereMany: '{names} are here.',
    nobodyHere: 'Nobody is here right now.',
    takesMinute: 'An answer usually takes a minute.',
    takesMinutes: 'An answer usually takes {n} minutes.',
    takesHour: 'An answer usually takes an hour.',
    takesHours: 'An answer usually takes {n} hours.',
    atOnce: 'Answers at once',
    fromTeam: 'From the team',
    hereNow: 'From the team, here now',
    whereTo: 'Where should the answer go?',
    whereToLeave: 'In case you leave: where should the answer go?',
    sendThere: 'Send it there',
    orLook: 'Or look in here again. The answer waits in this chat.',
    goesTo: 'An answer you miss here goes to {email}.',
    badEmail: 'That does not look like an email address.',
  },
  de: {
    assistant: 'KI-Assistent',
    aiNotice: 'Zuerst antwortet ein KI-Assistent. Ein Mensch übernimmt, sobald du es möchtest.',
    aiSees: 'Er sieht aus deinem Konto: {fields}.',
    aiPictures: 'Bilder, die du schickst, gehen auch an den KI-Assistenten.',
    sources: 'Aus',
    person: 'Mit einem Menschen sprechen',
    personComing: 'Ein Mensch aus dem Team antwortet hier.',
    resolve: 'Als erledigt markieren',
    done: 'Erledigt',
    resolvedNotice: 'Dieser Chat ist erledigt. Schreib einfach weiter, um ihn wieder zu öffnen.',
    newChat: 'Neuen Chat starten',
    earlier: 'Frühere Chats',
    back: 'Zurück zum Chat',
    stillOpen: 'Offen',
    thisChat: 'Dieser Chat',
    noMessages: 'Noch keine Nachrichten',
    unread: 'Ungelesen',
    welcome: 'Hallo! Wie können wir helfen?',
    connecting: 'Verbinde…',
    unavailable: 'Dieser Chat ist gerade nicht verfügbar.',
    notSignedIn: 'Melde dich auf der Seite an, um mit uns zu chatten.',
    ended: 'Die Chat-Sitzung ist beendet. Öffne den Chat erneut, um weiterzuschreiben.',
    email: 'E-Mail',
    replyByEmail: 'Wir antworten hier — und per E-Mail, falls du schon weg bist.',
    sendFailed: 'Nicht gesendet.',
    retry: 'Erneut versuchen',
    uploadFailed: 'Das Bild konnte nicht gesendet werden.',
    close: 'Chat schließen',
    team: 'Team',
    sending: 'Wird gesendet…',
    seen: 'Gesehen',
    typing: 'Jemand schreibt',
    attach: 'Bild hinzufügen',
    placeholder: 'Nachricht schreiben…',
    send: 'Senden',
    today: 'Heute',
    yesterday: 'Gestern',
    actions: 'Was mit dieser Nachricht geschehen soll',
    typingNamed: '{name} schreibt',
    chartTable: 'Dieselben Zahlen als Tabelle',
    expand: 'Vollbild',
    collapse: 'Vollbild beenden',
    home: 'Zurück zum Anfang',
    askHere: 'Stell deine Frage',
    often: 'Oft gefragt',
    allChats: 'Alle Chats',
    more: 'Mehr',
    helped: 'Das hat geholfen',
    dismiss: 'Ausblenden',
    joined: '{name} ist jetzt dabei',
    hereOne: '{names} ist da.',
    hereMany: '{names} sind da.',
    nobodyHere: 'Gerade ist niemand da.',
    takesMinute: 'Eine Antwort dauert meist eine Minute.',
    takesMinutes: 'Eine Antwort dauert meist {n} Minuten.',
    takesHour: 'Eine Antwort dauert meist eine Stunde.',
    takesHours: 'Eine Antwort dauert meist {n} Stunden.',
    atOnce: 'Antwortet sofort',
    fromTeam: 'Aus dem Team',
    hereNow: 'Aus dem Team, gerade da',
    whereTo: 'Wohin soll die Antwort?',
    whereToLeave: 'Falls du gehst: Wohin soll die Antwort?',
    sendThere: 'Dorthin schicken',
    orLook: 'Oder schau hier wieder vorbei. Die Antwort wartet in diesem Chat.',
    goesTo: 'Eine Antwort, die du hier verpasst, geht an {email}.',
    badEmail: 'Das sieht nicht nach einer E-Mail-Adresse aus.',
  },
  fr: {
    assistant: 'Assistant IA',
    aiNotice: 'Un assistant IA répond d’abord. Une personne prend le relais dès que vous le demandez.',
    aiSees: 'Il voit dans votre compte : {fields}.',
    aiPictures: 'Il reçoit aussi les images que vous envoyez.',
    sources: 'Source',
    person: 'Parler à une personne',
    personComing: 'Une personne de l’équipe va répondre ici.',
    resolve: 'Marquer comme résolu',
    done: 'Terminé',
    resolvedNotice: 'Cette conversation est résolue. Écrivez à nouveau pour la rouvrir.',
    newChat: 'Nouvelle conversation',
    earlier: 'Conversations précédentes',
    back: 'Retour à la conversation',
    stillOpen: 'Ouverte',
    thisChat: 'Cette conversation',
    noMessages: 'Pas encore de message',
    unread: 'Non lu',
    welcome: 'Bonjour ! Comment pouvons-nous aider ?',
    connecting: 'Connexion…',
    unavailable: 'Ce chat n’est pas disponible pour le moment.',
    notSignedIn: 'Connectez-vous sur le site pour discuter avec nous.',
    ended: 'La session de chat est terminée. Rouvrez le chat pour continuer.',
    email: 'E-mail',
    replyByEmail: 'Nous répondons ici — et par e-mail si vous êtes parti.',
    sendFailed: 'Non envoyé.',
    retry: 'Réessayer',
    uploadFailed: 'L’image n’a pas pu être envoyée.',
    close: 'Fermer le chat',
    team: 'Équipe',
    sending: 'Envoi…',
    seen: 'Vu',
    typing: 'Quelqu’un écrit',
    attach: 'Ajouter une image',
    placeholder: 'Écrire un message…',
    send: 'Envoyer',
    today: 'Aujourd’hui',
    yesterday: 'Hier',
    actions: 'Que faire de ce message',
    typingNamed: '{name} écrit',
    chartTable: 'Les mêmes chiffres sous forme de tableau',
    expand: 'Plein écran',
    collapse: 'Quitter le plein écran',
    home: 'Retour au début',
    askHere: 'Posez votre question',
    often: 'Questions fréquentes',
    allChats: 'Toutes les conversations',
    more: 'Plus',
    helped: 'Cela m’a aidé',
    dismiss: 'Masquer',
    joined: '{name} a rejoint la conversation',
    hereOne: '{names} est là.',
    hereMany: '{names} sont là.',
    nobodyHere: 'Personne n’est là pour le moment.',
    takesMinute: 'Une réponse prend en général une minute.',
    takesMinutes: 'Une réponse prend en général {n} minutes.',
    takesHour: 'Une réponse prend en général une heure.',
    takesHours: 'Une réponse prend en général {n} heures.',
    atOnce: 'Répond tout de suite',
    fromTeam: 'De l’équipe',
    hereNow: 'De l’équipe, présent en ce moment',
    whereTo: 'Où envoyer la réponse ?',
    whereToLeave: 'Si vous partez : où envoyer la réponse ?',
    sendThere: 'L’envoyer là',
    orLook: 'Ou revenez ici. La réponse attend dans cette conversation.',
    goesTo: 'Une réponse manquée ici est envoyée à {email}.',
    badEmail: 'Cela ne ressemble pas à une adresse e-mail.',
  },
} as const;

export type WidgetLocale = keyof typeof CATALOGUE;
type Words = { readonly [K in keyof (typeof CATALOGUE)['en']]: string };
export type WidgetWords = Omit<Words, 'typingNamed'> & ThreadWords & {
  /** "Grace and Alan are here." */
  here: (names: string[]) => string;
  /** "An answer usually takes 4 minutes.", from a measured number of them. */
  takes: (minutes: number) => string;
  /** A moment in a list: the clock today, the day before that. */
  brief: (at: number) => string;
};

/** The visitor's language, from what their browser asks for; English when it asks for nothing we speak. */
export function widgetLocale(languages: readonly string[] = navigator.languages ?? [navigator.language]): WidgetLocale {
  for (const candidate of languages) {
    const base = candidate.toLowerCase().split('-')[0];
    if (base in CATALOGUE) return base as WidgetLocale;
  }
  return 'en';
}

export function widgetWords(locale: WidgetLocale): WidgetWords {
  const words: Words = CATALOGUE[locale];
  const at = (timestamp: number) => new Date(timestamp);
  const sameYear = (timestamp: number) => at(timestamp).getFullYear() === new Date().getFullYear();
  return {
    ...words,
    typingNamed: (name: string) => words.typingNamed.replace('{name}', name),
    here: (names) => (names.length === 1 ? words.hereOne : words.hereMany)
      .replace('{names}', new Intl.ListFormat(locale, { type: 'conjunction' }).format(names)),
    // Rounded to what somebody would say: nobody waits "about 37 minutes".
    takes: (minutes) => {
      if (minutes <= 1) return words.takesMinute;
      if (minutes < 55) return words.takesMinutes.replace('{n}', String(minutes <= 10 ? minutes : Math.round(minutes / 5) * 5));
      const hours = Math.round(minutes / 60);
      return hours <= 1 ? words.takesHour : words.takesHours.replace('{n}', String(hours));
    },
    brief: (timestamp) => {
      const midnight = new Date().setHours(0, 0, 0, 0);
      if (timestamp >= midnight) return at(timestamp).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
      if (timestamp >= midnight - 86_400_000) return words.yesterday;
      return at(timestamp).toLocaleDateString(locale, { day: 'numeric', month: 'short', ...(sameYear(timestamp) ? {} : { year: 'numeric' }) });
    },
    clock: (timestamp) => at(timestamp).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' }),
    exact: (timestamp) => at(timestamp).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }),
    day: (timestamp) => at(timestamp).toLocaleDateString(locale, {
      weekday: 'long', day: 'numeric', month: 'long', ...(sameYear(timestamp) ? {} : { year: 'numeric' }),
    }),
  };
}

/**
 * The words shared with the app's own threads, and the key each copies.
 *
 * Only these are copies; the rest — the greeting, "often asked" — exist
 * nowhere else. `widget-words.test.ts` holds the copies to the app's catalogue.
 */
export const COPIED_FROM = {
  sending: 'thread.sending',
  seen: 'thread.seen',
  typing: 'thread.typing',
  typingNamed: 'thread.typingNamed',
  attach: 'thread.attach',
  placeholder: 'thread.placeholder',
  send: 'thread.send',
  today: 'chat.today',
  yesterday: 'chat.yesterday',
  actions: 'chat.messageActions',
  chartTable: 'insights.tableView',
} as const;

export const WIDGET_CATALOGUE = CATALOGUE;
