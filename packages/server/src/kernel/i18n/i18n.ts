/**
 * Server-side translation.
 *
 * The server writes two kinds of text a person reads: notification titles
 * (stored per recipient, so they can be rendered in that person's language at
 * the moment they are created) and emails (rendered per recipient too).
 * Everything else — API error messages — stays English, because it is read by
 * developers and logs, not by the interface.
 *
 * Deliberately a separate catalogue from the web app's: these strings have no
 * counterpart in the UI, and coupling the two would mean the server importing
 * a React module.
 */
import { todayIn } from '@kolibri/shared';
import { get, type Row } from '../platform/db/index.ts';
import { env } from '../platform/env.ts';

const en = {
  'notify.assigned': 'Assigned: {identifier} {title}',
  'notify.mentionedIn': 'You were mentioned in {context}',
  'notify.newComment': 'New comment on {identifier}',
  'notify.newPageComment': 'New comment on “{title}”',
  'notify.pageChanged': '“{title}” was edited',
  'notify.dueSoon': '{identifier} {title} is due {date}',
  'notify.overdue': '{identifier} {title} was due {date}',
  'notify.intake': 'Somebody reported something from outside',
  'notify.support': '{name} via {widget}',
  'mail.supportSubject': 'New reply from {widget}',
  'mail.supportBody': '{agent} answered you:',
  'mail.supportOpen': 'Reply in the chat on the site you wrote from.',
  'mail.supportAnswer': 'You can answer this email: your reply reaches us in the chat.',
  'support.taskFrom': 'From the support chat with {name} via {widget}',
  // The model in a support widget, as the window and the inbox already call it.
  'support.assistant': 'AI assistant',
  // What a visitor reads when the model hands over without a word of its own.
  'support.handoverLine': 'A person from the team will reply here.',
  'support.handoverAgain': 'Thanks — the team has this too and will reply here.',
  'notify.sharedNote': 'A note on the shared “{title}”',
  'notify.message': '{name} in {channel}',
  'notify.directMessage': '{name} sent you a message',
  'notify.decision': 'The team is being asked: {question}',
  'notify.agenda': 'You are responsible for “{title}” in {meeting}',
  'notify.incidentManager': 'You are the incident manager for {identifier}: {summary}',
  'notify.incidentResponder': 'You were put on {identifier}: {summary}',
  'notify.incidentMajor': 'Critical incident {identifier}: {summary}',
  'notify.productStage': '{name} is now: {stage}',
  'notify.productConverted': '{name} is a product now — in the catalogue as a draft',
  'notify.stage.idea': 'Idea',
  'notify.stage.planned': 'Planned',
  'notify.stage.building': 'In development',
  'notify.stage.internal': 'Usable internally',
  'notify.stage.pilot': 'Pilot',
  'notify.stage.available': 'Available',
  'notify.stage.sunset': 'Being phased out',
  'notify.stage.unassessed': 'Not assessed',
  'notify.productHidden': '{name} is off the roadmap: {reason}',
  'notify.productShown': '{name} is back on the roadmap',
  'notify.productAutoHidden': '{name} has been available for {days} days and is off the roadmap: Done',
  'notify.hidden.done': 'Done',
  'notify.hidden.out_of_scope': 'Out of scope',
  'notify.hidden.on_hold': 'On hold',
  'notify.hidden.other': 'Another reason',

  /* The minutes of a meeting, when an assistant files them as a page. The
     browser has the same words in its own catalogue; see `MinutesWords`. */
  'minutes.title': 'Minutes: {title}',
  'minutes.attendees': 'Attendees',
  'minutes.projects': 'Projects',
  'minutes.assignees': 'Responsible',
  'minutes.broughtBy': 'Brought by',
  'minutes.notes': 'Notes',
  'minutes.tasks': 'Tasks',
  'minutes.continued': 'continued from an earlier meeting',
  'minutes.empty': 'Nothing was on the agenda.',
  'minutes.open': 'Open',
  'minutes.discussed': 'Discussed',
  'minutes.deferred': 'Deferred',

  /* A post-incident review, when an assistant files one as a page. The browser
     has the same words in its own catalogue; see `ReviewWords`. */
  'review.title': 'Post-incident review',
  'review.summary': 'Summary',
  'review.impact': 'Impact',
  'review.timeline': 'Timeline',
  'review.rootCause': 'Root cause',
  'review.resolution': 'Resolution',
  'review.followUps': 'Follow-ups',
  'review.lessons': 'Lessons learned',
  'review.priority': 'Priority',
  'review.status': 'Status',
  'review.manager': 'Incident manager',
  'review.applications': 'Affected applications',
  'review.started': 'Impact started',
  'review.detected': 'Detected',
  'review.ended': 'Impact ended',
  'review.duration': 'Duration of impact',
  'review.timeToDetect': 'Time to detect',
  'review.timeToResolve': 'Time to resolve',
  'review.financialImpact': 'Financial impact',
  'review.affectedUsers': 'Users affected',
  'review.none': '—',
  'review.toBeWritten': 'To be written.',

  /* Telegram. Short on purpose: these are read on a phone, in a chat, next to
     messages from actual people. */
  'telegram.open': 'Open in Kolibri',
  'telegram.connected': 'Connected. Kolibri will send your notifications here. Send /stop to disconnect.',
  'telegram.disconnected': 'Disconnected. Kolibri will not message you here again.',
  'telegram.needCode': 'This link is missing its code. Open Kolibri, go to Settings → Notifications and press Connect.',
  'telegram.codeExpired': 'That code has expired or was already used. Open Kolibri and press Connect again.',
  'telegram.testTitle': 'Telegram is working',
  'telegram.testBody': 'This is a test message from your Kolibri instance.',

  'mail.digestSubject': '{count} updates in Kolibri',
  'mail.greeting': 'Hello {name},',
  'mail.by': 'by {name}',
  'mail.openInbox': 'Open your inbox: {url}',
  'mail.turnOff': 'Turn these emails off: {url}',
  'mail.turnOffLabel': 'Turn these emails off',
  'mail.openKolibri': 'Open Kolibri',
  'mail.why': 'You are receiving this because you are involved in this work.',

  'mail.inviteSubject': '{inviter} invited you to {workspace} on Kolibri',
  'mail.inviteTitle': 'Join {workspace}',
  'mail.inviteBody': '{inviter} invited you to join "{workspace}" on Kolibri.',
  'mail.inviteAccept': 'Accept the invitation',
  'mail.inviteAcceptLink': 'Accept the invitation: {url}',
  'mail.inviteIgnore': 'If you were not expecting this, you can ignore this message.',

  'mail.testSubject': 'Kolibri test email',
  'mail.testTitle': 'SMTP is working',
  'mail.testText': 'This is a test message from Kolibri.\n\nIf you can read it, SMTP is configured correctly.',
  'mail.testBody': 'This is a test message from your Kolibri instance.',
  'mail.testRelay': 'Relay: {relay}',
  'mail.backToSettings': 'Back to settings',

  /* The nightly backup, when it goes to an address. Read by whoever runs the
     server, often weeks after they set it up — so each one says what it holds,
     how to put it back, and what it costs to have it lying in a mailbox. */
  'backup.subject': 'Kolibri backup {name} — {instance}',
  'backup.body': 'Attached is the snapshot of {instance} taken {when}: {counts}.',
  'backup.howToRestore': 'To put it back: Settings → Data → Restore from a file, and choose this attachment.',
  'backup.filesInBucket': 'Uploaded files are not in the attachment. They are in {bucket}, and a restore on an instance with that bucket set up fetches them from there.',
  'backup.filesInDirectory': 'Uploaded files are not in the attachment; the snapshot in {dir} on the server has them.',
  'backup.filesInStore': 'Uploaded files are not in the attachment; they stay in the object store this instance uses.',
  'backup.filesNowhere': 'Uploaded files are not in the attachment, and no bucket is set up to keep them: restoring this brings back every table and none of the files.',
  'backup.bucketFailed': 'Tonight’s copy to {bucket} did not arrive: {problem}',
  'backup.sensitive': 'The attachment is the whole database — every workspace and every account. Anybody who can read this mailbox can read all of it.',
  'backup.tooLargeSubject': 'Kolibri backup {name} — too large to email',
  'backup.tooLarge': 'Tonight’s snapshot of {instance} is {size}, more than the {limit} this instance sends by email, so it is not attached.',
  'backup.refusedSubject': 'Kolibri backup {name} — refused by the mail provider',
  'backup.refused': 'Tonight’s snapshot of {instance} could not be sent as an attachment. The mail provider said: {reason}',
  'backup.keptInDirectory': 'It is kept in {dir} on the server.',
  'backup.keptInBucket': 'It is in {bucket}.',
  'backup.keptNowhere': 'Nothing else keeps a copy of it. Set up a bucket in Settings → Server → Backups, or raise KOLIBRI_BACKUP_EMAIL_MAX_MB if the mail provider takes more.',
  'backup.failedSubject': 'Kolibri backup failed — {instance}',
  'backup.failed': 'The backup of {instance} at {when} did not complete: {problem}',
  'backup.failedNext': 'Nothing was sent anywhere tonight. Settings → Data lists the backups and has a button to try again.',
  'backup.testSubject': 'Kolibri backup test — {instance}',
  'backup.testBody': 'This is how the nightly backup of {instance} will arrive: as a .zip attached to a message like this one. This one holds only a note. If it reached you with its attachment, the mail provider accepts it.',
  'backup.testFile': 'A test attachment from Kolibri. The real one holds kolibri.sqlite and manifest.json.',

  /* A new project's workflow and labels are seeded in the creator's language.
     They are ordinary editable rows afterwards — this only decides the first
     impression, which should not be in a language the team does not use. */
  'seed.stateBacklog': 'Backlog',
  'seed.stateTodo': 'Todo',
  'seed.stateInProgress': 'In Progress',
  'seed.stateInReview': 'In Review',
  'seed.stateDone': 'Done',
  'seed.stateCancelled': 'Cancelled',
  'seed.labelBug': 'bug',
  'seed.labelFeature': 'feature',
  'seed.labelImprovement': 'improvement',
  'seed.labelDocumentation': 'documentation',
  'seed.pageStatusDraft': 'Draft',
  'seed.pageStatusReview': 'In review',
  'seed.pageStatusFinal': 'Final',
  'seed.pageStatusSuperseded': 'Superseded',
  'seed.pageTypeConcept': 'Concept',
  'seed.pageTypeMinutes': 'Meeting notes',
  'seed.pageTypeDecision': 'Decision',
  'seed.pageTypeGuide': 'Guide',
  'seed.pageTypeRunbook': 'Runbook',
  'seed.pageTypeReport': 'Report',
  /* The page every filed minutes of one meeting series hangs under. */
  'minutes.series': 'Meeting minutes: {title}',

  /* The feedback template and rule every new project starts with. */
  'seed.feedbackTemplate': 'Feedback request',
  'seed.feedbackTitle': 'Feedback: {identifier} {title}',
  'seed.feedbackBody': '{identifier} **{title}** moved to *{state}* and is ready for a look.\n\nThe task: {url}\n\nLeave what you find as comments on that task, and close this one when you are done.',
  'seed.feedbackSub1': 'Does it do what the task asked for?',
  'seed.feedbackSub2': 'Anything here that will surprise somebody later?',
  'seed.feedbackSub3': 'Is it written down where the next person will look?',
  'seed.feedbackRule': 'Ask for feedback when a task enters review',
  'seed.starterProject': 'Getting started',
} as const;

type Catalogue = { readonly [K in keyof typeof en]: string };

const de: Catalogue = {
  'notify.assigned': 'Zugewiesen: {identifier} {title}',
  'notify.mentionedIn': 'Du wurdest in {context} erwähnt',
  'notify.newComment': 'Neuer Kommentar zu {identifier}',
  'notify.newPageComment': 'Neuer Kommentar zu „{title}“',
  'notify.pageChanged': '„{title}“ wurde bearbeitet',
  'notify.dueSoon': '{identifier} {title} ist am {date} fällig',
  'notify.overdue': '{identifier} {title} war am {date} fällig',
  'notify.intake': 'Jemand von außerhalb hat etwas gemeldet',
  'notify.support': '{name} über {widget}',
  'mail.supportSubject': 'Neue Antwort von {widget}',
  'mail.supportBody': '{agent} hat dir geantwortet:',
  'mail.supportOpen': 'Antworte im Chat auf der Seite, von der aus du geschrieben hast.',
  'mail.supportAnswer': 'Du kannst auf diese E-Mail antworten: Deine Antwort landet bei uns im Chat.',
  'support.taskFrom': 'Aus dem Support-Chat mit {name} über {widget}',
  'support.assistant': 'KI-Assistent',
  'support.handoverLine': 'Eine Person aus dem Team antwortet dir hier.',
  'support.handoverAgain': 'Danke – das Team hat auch das und antwortet dir hier.',
  'notify.sharedNote': 'Eine Notiz zur geteilten Seite „{title}“',
  'notify.message': '{name} in {channel}',
  'notify.directMessage': '{name} hat dir geschrieben',
  'notify.decision': 'Das Team wird gefragt: {question}',
  'notify.agenda': 'Du bist zuständig für „{title}“ in {meeting}',
  'notify.incidentManager': 'Du bist Incident Manager für {identifier}: {summary}',
  'notify.incidentResponder': 'Du wurdest {identifier} zugeteilt: {summary}',
  'notify.incidentMajor': 'Kritischer Incident {identifier}: {summary}',
  'notify.productStage': '{name} ist jetzt: {stage}',
  'notify.productConverted': '{name} ist jetzt ein Produkt — als Entwurf im Katalog',
  'notify.stage.idea': 'Idee',
  'notify.stage.planned': 'Geplant',
  'notify.stage.building': 'In Entwicklung',
  'notify.stage.internal': 'Intern nutzbar',
  'notify.stage.pilot': 'Pilot',
  'notify.stage.available': 'Verfügbar',
  'notify.stage.sunset': 'Läuft aus',
  'notify.stage.unassessed': 'Nicht eingeschätzt',
  'notify.productHidden': '{name} ist von der Roadmap ausgeblendet: {reason}',
  'notify.productShown': '{name} ist wieder auf der Roadmap',
  'notify.productAutoHidden': '{name} ist seit {days} Tagen verfügbar und von der Roadmap ausgeblendet: Fertig',
  'notify.hidden.done': 'Fertig',
  'notify.hidden.out_of_scope': 'Out of Scope',
  'notify.hidden.on_hold': 'Zurückgestellt',
  'notify.hidden.other': 'Anderer Grund',

  'minutes.title': 'Protokoll: {title}',
  'minutes.attendees': 'Teilnehmende',
  'minutes.projects': 'Projekte',
  'minutes.assignees': 'Zuständig',
  'minutes.broughtBy': 'Eingebracht von',
  'minutes.notes': 'Notizen',
  'minutes.tasks': 'Aufgaben',
  'minutes.continued': 'fortgesetzt aus einem früheren Meeting',
  'minutes.empty': 'Es stand nichts auf der Agenda.',
  'minutes.open': 'Offen',
  'minutes.discussed': 'Besprochen',
  'minutes.deferred': 'Vertagt',

  'review.title': 'Post-Incident-Review',
  'review.summary': 'Zusammenfassung',
  'review.impact': 'Auswirkung',
  'review.timeline': 'Zeitlicher Ablauf',
  'review.rootCause': 'Ursache',
  'review.resolution': 'Lösung',
  'review.followUps': 'Folgeaufgaben',
  'review.lessons': 'Lehren daraus',
  'review.priority': 'Priorität',
  'review.status': 'Status',
  'review.manager': 'Incident Manager',
  'review.applications': 'Betroffene Applikationen',
  'review.started': 'Beginn der Auswirkung',
  'review.detected': 'Erkannt',
  'review.ended': 'Ende der Auswirkung',
  'review.duration': 'Dauer der Auswirkung',
  'review.timeToDetect': 'Zeit bis zur Erkennung',
  'review.timeToResolve': 'Zeit bis zur Lösung',
  'review.financialImpact': 'Finanzieller Schaden',
  'review.affectedUsers': 'Betroffene Nutzer',
  'review.none': '—',
  'review.toBeWritten': 'Noch zu schreiben.',

  'telegram.open': 'In Kolibri öffnen',
  'telegram.connected': 'Verbunden. Kolibri schickt deine Benachrichtigungen hierher. Zum Trennen /stop senden.',
  'telegram.disconnected': 'Getrennt. Kolibri schreibt dir hier nicht mehr.',
  'telegram.needCode': 'Diesem Link fehlt der Code. Öffne Kolibri, geh zu Einstellungen → Benachrichtigungen und drücke Verbinden.',
  'telegram.codeExpired': 'Der Code ist abgelaufen oder wurde schon benutzt. Öffne Kolibri und drücke noch einmal Verbinden.',
  'telegram.testTitle': 'Telegram funktioniert',
  'telegram.testBody': 'Das ist eine Testnachricht deiner Kolibri-Instanz.',

  'mail.digestSubject': '{count} Neuigkeiten in Kolibri',
  'mail.greeting': 'Hallo {name},',
  'mail.by': 'von {name}',
  'mail.openInbox': 'Posteingang öffnen: {url}',
  'mail.turnOff': 'Diese E-Mails abbestellen: {url}',
  'mail.turnOffLabel': 'Diese E-Mails abbestellen',
  'mail.openKolibri': 'Kolibri öffnen',
  'mail.why': 'Du bekommst diese Nachricht, weil du an dieser Arbeit beteiligt bist.',

  'mail.inviteSubject': '{inviter} hat dich zu {workspace} auf Kolibri eingeladen',
  'mail.inviteTitle': '{workspace} beitreten',
  'mail.inviteBody': '{inviter} hat dich eingeladen, „{workspace}“ auf Kolibri beizutreten.',
  'mail.inviteAccept': 'Einladung annehmen',
  'mail.inviteAcceptLink': 'Einladung annehmen: {url}',
  'mail.inviteIgnore': 'Wenn du damit nicht gerechnet hast, kannst du diese Nachricht ignorieren.',

  'mail.testSubject': 'Kolibri-Testmail',
  'mail.testTitle': 'SMTP funktioniert',
  'mail.testText': 'Dies ist eine Testnachricht von Kolibri.\n\nWenn du sie lesen kannst, ist SMTP richtig konfiguriert.',
  'mail.testBody': 'Dies ist eine Testnachricht von deiner Kolibri-Instanz.',
  'mail.testRelay': 'Relay: {relay}',
  'mail.backToSettings': 'Zurück zu den Einstellungen',

  'backup.subject': 'Kolibri-Backup {name} — {instance}',
  'backup.body': 'Im Anhang liegt der Snapshot von {instance} vom {when}: {counts}.',
  'backup.howToRestore': 'Zum Zurückspielen: Einstellungen → Daten → Aus einer Datei wiederherstellen, und diesen Anhang wählen.',
  'backup.filesInBucket': 'Hochgeladene Dateien sind nicht im Anhang. Sie liegen in {bucket}, und ein Restore auf einer Instanz mit diesem Bucket holt sie von dort.',
  'backup.filesInDirectory': 'Hochgeladene Dateien sind nicht im Anhang; der Snapshot in {dir} auf dem Server enthält sie.',
  'backup.filesInStore': 'Hochgeladene Dateien sind nicht im Anhang; sie bleiben im Objektspeicher dieser Instanz.',
  'backup.filesNowhere': 'Hochgeladene Dateien sind nicht im Anhang, und kein Bucket bewahrt sie auf: Wer das zurückspielt, bekommt jede Tabelle und keine der Dateien.',
  'backup.bucketFailed': 'Die Kopie von heute Nacht nach {bucket} ist nicht angekommen: {problem}',
  'backup.sensitive': 'Der Anhang ist die ganze Datenbank — jeder Workspace und jedes Konto. Wer dieses Postfach lesen kann, kann all das lesen.',
  'backup.tooLargeSubject': 'Kolibri-Backup {name} — zu groß für eine E-Mail',
  'backup.tooLarge': 'Der Snapshot von {instance} ist heute Nacht {size} groß, mehr als die {limit}, die diese Instanz per E-Mail verschickt — er hängt deshalb nicht an.',
  'backup.refusedSubject': 'Kolibri-Backup {name} — vom Mailanbieter abgelehnt',
  'backup.refused': 'Der Snapshot von {instance} ließ sich heute Nacht nicht als Anhang verschicken. Der Mailanbieter sagte: {reason}',
  'backup.keptInDirectory': 'Er liegt in {dir} auf dem Server.',
  'backup.keptInBucket': 'Er liegt in {bucket}.',
  'backup.keptNowhere': 'Sonst bewahrt ihn nichts auf. Unter Einstellungen → Server → Backups lässt sich ein Bucket einrichten — oder KOLIBRI_BACKUP_EMAIL_MAX_MB erhöhen, falls der Mailanbieter mehr annimmt.',
  'backup.failedSubject': 'Kolibri-Backup fehlgeschlagen — {instance}',
  'backup.failed': 'Das Backup von {instance} am {when} ist nicht fertig geworden: {problem}',
  'backup.failedNext': 'Heute Nacht wurde nichts verschickt. Einstellungen → Daten zeigt die Backups und hat einen Knopf, es noch einmal zu versuchen.',
  'backup.testSubject': 'Kolibri-Backup-Test — {instance}',
  'backup.testBody': 'So kommt das nächtliche Backup von {instance} an: als .zip im Anhang einer Nachricht wie dieser. Diese hier enthält nur eine Notiz. Ist sie mit Anhang angekommen, nimmt der Mailanbieter ihn an.',
  'backup.testFile': 'Ein Test-Anhang von Kolibri. Der echte enthält kolibri.sqlite und manifest.json.',

  'seed.stateBacklog': 'Backlog',
  'seed.stateTodo': 'Zu erledigen',
  'seed.stateInProgress': 'In Arbeit',
  'seed.stateInReview': 'In Review',
  'seed.stateDone': 'Erledigt',
  'seed.stateCancelled': 'Abgebrochen',
  'seed.labelBug': 'Bug',
  'seed.labelFeature': 'Feature',
  'seed.labelImprovement': 'Verbesserung',
  'seed.labelDocumentation': 'Dokumentation',
  'seed.pageStatusDraft': 'Entwurf',
  'seed.pageStatusReview': 'Im Review',
  'seed.pageStatusFinal': 'Final',
  'seed.pageStatusSuperseded': 'Überholt',
  'seed.pageTypeConcept': 'Konzept',
  'seed.pageTypeMinutes': 'Protokoll',
  'seed.pageTypeDecision': 'Entscheidung',
  'seed.pageTypeGuide': 'Leitfaden',
  'seed.pageTypeRunbook': 'Runbook',
  'seed.pageTypeReport': 'Bericht',
  'minutes.series': 'Protokolle: {title}',

  'seed.feedbackTemplate': 'Feedback anfordern',
  'seed.feedbackTitle': 'Feedback: {identifier} {title}',
  'seed.feedbackBody': '{identifier} **{title}** steht jetzt auf *{state}* und wartet auf einen Blick.\n\nZur Aufgabe: {url}\n\nSchreib deine Anmerkungen als Kommentare an diese Aufgabe und schließ die hier, wenn du fertig bist.',
  'seed.feedbackSub1': 'Tut es, was die Aufgabe verlangt hat?',
  'seed.feedbackSub2': 'Gibt es hier etwas, das später jemanden überrascht?',
  'seed.feedbackSub3': 'Steht es dort geschrieben, wo die nächste Person nachschaut?',
  'seed.feedbackRule': 'Feedback anfordern, wenn eine Aufgabe in Review geht',
  'seed.starterProject': 'Erste Schritte',
};

/**
 * French, written by machine and not yet read back by a native speaker.
 *
 * Shipping it is a judgement call: an unreviewed catalogue is worse than a good
 * one and better than none, and the app says which this is where somebody picks
 * it. Corrections are the cheapest contribution this project accepts — one file,
 * no build step, and the types refuse a missing key.
 */
const fr: Catalogue = {
  'notify.assigned': 'Assigné : {identifier} {title}',
  'notify.mentionedIn': 'Vous avez été mentionné dans {context}',
  'notify.newComment': 'Nouveau commentaire sur {identifier}',
  'notify.newPageComment': 'Nouveau commentaire sur « {title} »',
  'notify.pageChanged': '« {title} » a été modifiée',
  'notify.dueSoon': '{identifier} {title} est à rendre le {date}',
  'notify.overdue': '{identifier} {title} était à rendre le {date}',
  'notify.intake': 'Quelqu’un de l’extérieur a signalé quelque chose',
  'notify.support': '{name} via {widget}',
  'mail.supportSubject': 'Nouvelle réponse de {widget}',
  'mail.supportBody': '{agent} vous a répondu :',
  'mail.supportOpen': 'Répondez dans le chat du site depuis lequel vous avez écrit.',
  'mail.supportAnswer': 'Vous pouvez répondre à cet e-mail : votre réponse nous parvient dans le chat.',
  'support.taskFrom': 'Depuis le chat d’assistance avec {name} via {widget}',
  'support.assistant': 'Assistant IA',
  'support.handoverLine': 'Une personne de l’équipe vous répondra ici.',
  'support.handoverAgain': 'Merci — l’équipe l’a aussi et vous répondra ici.',
  'notify.sharedNote': 'Une note sur la page partagée « {title} »',
  'notify.message': '{name} dans {channel}',
  'notify.directMessage': '{name} vous a envoyé un message',
  'notify.decision': 'L’équipe est consultée : {question}',
  'notify.agenda': 'Vous êtes responsable de « {title} » dans {meeting}',
  'notify.incidentManager': 'Vous êtes responsable de l’incident {identifier} : {summary}',
  'notify.incidentResponder': 'Vous avez été affecté à {identifier} : {summary}',
  'notify.incidentMajor': 'Incident critique {identifier} : {summary}',
  'notify.productStage': '{name} est maintenant : {stage}',
  'notify.productConverted': '{name} est maintenant un produit — au catalogue comme brouillon',
  'notify.stage.idea': 'Idée',
  'notify.stage.planned': 'Planifié',
  'notify.stage.building': 'En développement',
  'notify.stage.internal': 'Utilisable en interne',
  'notify.stage.pilot': 'Pilote',
  'notify.stage.available': 'Disponible',
  'notify.stage.sunset': 'En fin de vie',
  'notify.stage.unassessed': 'Non évalué',
  'notify.productHidden': '{name} est masqué de la feuille de route : {reason}',
  'notify.productShown': '{name} est de retour sur la feuille de route',
  'notify.productAutoHidden': '{name} est disponible depuis {days} jours et masqué de la feuille de route : terminé',
  'notify.hidden.done': 'Terminé',
  'notify.hidden.out_of_scope': 'Hors périmètre',
  'notify.hidden.on_hold': 'En attente',
  'notify.hidden.other': 'Autre raison',

  'minutes.title': 'Compte rendu : {title}',
  'minutes.attendees': 'Participants',
  'minutes.projects': 'Projets',
  'minutes.assignees': 'Responsables',
  'minutes.broughtBy': 'Proposé par',
  'minutes.notes': 'Notes',
  'minutes.tasks': 'Tâches',
  'minutes.continued': 'repris d’une réunion précédente',
  'minutes.empty': 'Rien n’était à l’ordre du jour.',
  'minutes.open': 'Ouvert',
  'minutes.discussed': 'Traité',
  'minutes.deferred': 'Reporté',

  'review.title': 'Revue post-incident',
  'review.summary': 'Résumé',
  'review.impact': 'Impact',
  'review.timeline': 'Chronologie',
  'review.rootCause': 'Cause racine',
  'review.resolution': 'Résolution',
  'review.followUps': 'Actions de suivi',
  'review.lessons': 'Enseignements',
  'review.priority': 'Priorité',
  'review.status': 'Statut',
  'review.manager': 'Responsable de l’incident',
  'review.applications': 'Applications touchées',
  'review.started': 'Début de l’impact',
  'review.detected': 'Détecté',
  'review.ended': 'Fin de l’impact',
  'review.duration': 'Durée de l’impact',
  'review.timeToDetect': 'Délai de détection',
  'review.timeToResolve': 'Délai de résolution',
  'review.financialImpact': 'Impact financier',
  'review.affectedUsers': 'Utilisateurs touchés',
  'review.none': '—',
  'review.toBeWritten': 'À rédiger.',

  'telegram.open': 'Ouvrir dans Kolibri',
  'telegram.connected': 'Connecté. Kolibri enverra vos notifications ici. Envoyez /stop pour vous déconnecter.',
  'telegram.disconnected': 'Déconnecté. Kolibri ne vous écrira plus ici.',
  'telegram.needCode': 'Il manque le code à ce lien. Ouvrez Kolibri, allez dans Paramètres → Notifications et appuyez sur Connecter.',
  'telegram.codeExpired': 'Ce code a expiré ou a déjà été utilisé. Ouvrez Kolibri et appuyez de nouveau sur Connecter.',
  'telegram.testTitle': 'Telegram fonctionne',
  'telegram.testBody': 'Ceci est un message de test de votre instance Kolibri.',

  'mail.digestSubject': '{count} nouveautés dans Kolibri',
  'mail.greeting': 'Bonjour {name},',
  'mail.by': 'par {name}',
  'mail.openInbox': 'Ouvrir votre boîte de réception : {url}',
  'mail.turnOff': 'Désactiver ces e-mails : {url}',
  'mail.turnOffLabel': 'Désactiver ces e-mails',
  'mail.openKolibri': 'Ouvrir Kolibri',
  'mail.why': 'Vous recevez ce message parce que vous participez à ce travail.',

  'mail.inviteSubject': '{inviter} vous invite à rejoindre {workspace} sur Kolibri',
  'mail.inviteTitle': 'Rejoindre {workspace}',
  'mail.inviteBody': '{inviter} vous invite à rejoindre « {workspace} » sur Kolibri.',
  'mail.inviteAccept': 'Accepter l’invitation',
  'mail.inviteAcceptLink': 'Accepter l’invitation : {url}',
  'mail.inviteIgnore': 'Si vous ne vous y attendiez pas, vous pouvez ignorer ce message.',

  'mail.testSubject': 'E-mail de test Kolibri',
  'mail.testTitle': 'Le SMTP fonctionne',
  'mail.testText': 'Ceci est un message de test envoyé par Kolibri.\n\nSi vous le lisez, le SMTP est correctement configuré.',
  'mail.testBody': 'Ceci est un message de test envoyé par votre instance Kolibri.',
  'mail.testRelay': 'Relais : {relay}',
  'mail.backToSettings': 'Retour aux réglages',

  'backup.subject': 'Sauvegarde Kolibri {name} — {instance}',
  'backup.body': 'Ci-joint l’instantané de {instance} pris le {when} : {counts}.',
  'backup.howToRestore': 'Pour le remettre en place : Réglages → Données → Restaurer depuis un fichier, puis choisir cette pièce jointe.',
  'backup.filesInBucket': 'Les fichiers envoyés ne sont pas dans la pièce jointe. Ils sont dans {bucket}, et une restauration sur une instance configurée avec ce bucket les y récupère.',
  'backup.filesInDirectory': 'Les fichiers envoyés ne sont pas dans la pièce jointe ; l’instantané dans {dir} sur le serveur les contient.',
  'backup.filesInStore': 'Les fichiers envoyés ne sont pas dans la pièce jointe ; ils restent dans le stockage objet de cette instance.',
  'backup.filesNowhere': 'Les fichiers envoyés ne sont pas dans la pièce jointe, et aucun bucket ne les conserve : restaurer ceci ramène toutes les tables et aucun des fichiers.',
  'backup.bucketFailed': 'La copie de cette nuit vers {bucket} n’est pas arrivée : {problem}',
  'backup.sensitive': 'La pièce jointe est la base de données entière — chaque espace de travail et chaque compte. Quiconque peut lire cette boîte peut tout lire.',
  'backup.tooLargeSubject': 'Sauvegarde Kolibri {name} — trop volumineuse pour un e-mail',
  'backup.tooLarge': 'L’instantané de {instance} fait {size} cette nuit, plus que les {limit} que cette instance envoie par e-mail ; il n’est donc pas joint.',
  'backup.refusedSubject': 'Sauvegarde Kolibri {name} — refusée par le fournisseur de messagerie',
  'backup.refused': 'L’instantané de {instance} n’a pas pu être envoyé en pièce jointe cette nuit. Le fournisseur a répondu : {reason}',
  'backup.keptInDirectory': 'Il est conservé dans {dir} sur le serveur.',
  'backup.keptInBucket': 'Il est dans {bucket}.',
  'backup.keptNowhere': 'Rien d’autre n’en garde de copie. Configurez un bucket dans Réglages → Serveur → Sauvegardes, ou augmentez KOLIBRI_BACKUP_EMAIL_MAX_MB si le fournisseur accepte davantage.',
  'backup.failedSubject': 'Échec de la sauvegarde Kolibri — {instance}',
  'backup.failed': 'La sauvegarde de {instance} du {when} n’a pas abouti : {problem}',
  'backup.failedNext': 'Rien n’a été envoyé cette nuit. Réglages → Données liste les sauvegardes et propose de réessayer.',
  'backup.testSubject': 'Test de sauvegarde Kolibri — {instance}',
  'backup.testBody': 'Voici comment la sauvegarde nocturne de {instance} arrivera : un .zip joint à un message comme celui-ci. Celui-ci ne contient qu’une note. S’il vous est parvenu avec sa pièce jointe, le fournisseur l’accepte.',
  'backup.testFile': 'Une pièce jointe de test de Kolibri. La vraie contient kolibri.sqlite et manifest.json.',

  'seed.stateBacklog': 'À trier',
  'seed.stateTodo': 'À faire',
  'seed.stateInProgress': 'En cours',
  'seed.stateInReview': 'En relecture',
  'seed.stateDone': 'Terminé',
  'seed.stateCancelled': 'Annulé',
  'seed.labelBug': 'bogue',
  'seed.labelFeature': 'fonctionnalité',
  'seed.labelImprovement': 'amélioration',
  'seed.labelDocumentation': 'documentation',
  'seed.pageStatusDraft': 'Brouillon',
  'seed.pageStatusReview': 'En relecture',
  'seed.pageStatusFinal': 'Final',
  'seed.pageStatusSuperseded': 'Obsolète',
  'seed.pageTypeConcept': 'Concept',
  'seed.pageTypeMinutes': 'Compte rendu',
  'seed.pageTypeDecision': 'Décision',
  'seed.pageTypeGuide': 'Guide',
  'seed.pageTypeRunbook': 'Procédure',
  'seed.pageTypeReport': 'Rapport',
  'minutes.series': 'Comptes rendus : {title}',

  'seed.feedbackTemplate': 'Demande de retour',
  'seed.feedbackTitle': 'Retour : {identifier} {title}',
  'seed.feedbackBody': '{identifier} **{title}** est passée en *{state}* et attend un regard.\n\nLa tâche : {url}\n\nLaissez vos remarques en commentaire sur cette tâche, puis fermez celle-ci quand vous avez terminé.',
  'seed.feedbackSub1': 'Est-ce que cela fait ce que la tâche demandait ?',
  'seed.feedbackSub2': 'Y a-t-il quelque chose ici qui surprendra quelqu’un plus tard ?',
  'seed.feedbackSub3': 'Est-ce noté là où la prochaine personne ira chercher ?',
  'seed.feedbackRule': 'Demander un retour quand une tâche passe en relecture',
  'seed.starterProject': 'Premiers pas',
};

export const LOCALES = { en, de, fr } as const;
export type Locale = keyof typeof LOCALES;
export type ServerKey = keyof typeof en;

export const isLocale = (value: unknown): value is Locale =>
  typeof value === 'string' && value in LOCALES;

/** The locale used when a user has not picked one. */
export const defaultLocale = (): Locale => (isLocale(env.defaultLocale) ? env.defaultLocale : 'en');

export function translate(locale: Locale, key: ServerKey, vars?: Record<string, string | number>): string {
  // A locale that is not compiled in can still reach here from a stale database
  // row; English is a better answer than a crash or a raw key.
  const catalogue = (LOCALES[locale] ?? en) as Record<string, string>;
  const template = catalogue[key] ?? en[key] ?? key;
  return vars
    ? template.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match))
    : template;
}

/** The recipient's own language, falling back to the instance default. */
export function localeOf(userId: string | null | undefined): Locale {
  if (!userId) return defaultLocale();
  const row = get<Row>(`SELECT locale FROM users WHERE id = ?`, userId);
  return isLocale(row?.locale) ? row.locale : defaultLocale();
}

/** Today in the user's own time zone, or the server's when they have not set one. */
export function todayFor(userId: string | null | undefined, at: number = Date.now()): string {
  const zone = userId ? get<Row>(`SELECT timezone FROM users WHERE id = ?`, userId)?.timezone : null;
  return todayIn(typeof zone === 'string' ? zone : null, at);
}

/** Bound translator for one recipient, so call sites stay readable. */
export const translatorFor = (userId: string | null | undefined) => {
  const locale = localeOf(userId);
  return (key: ServerKey, vars?: Record<string, string | number>) => translate(locale, key, vars);
};
