/**
 * The settings that belong to the server rather than to a workspace.
 *
 * A relay, a bot token, a model key, and where the backups go. All of them used
 * to live in a compose file, which is the right place for a platform team and
 * the wrong one for the person who set this up on a Sunday and now wants
 * password resets to arrive: editing that file means finding the machine,
 * changing a line and restarting the container, and none of those steps is
 * available from a phone. For backups it was worse — the only place they could
 * go was a directory, and a directory is a volume somebody has to mount.
 *
 * Two things this screen owes the person reading it. It says where each value
 * is *coming from*, because an instance whose compose file already sets a
 * relay is a different situation from an empty one and the difference is
 * invisible otherwise. And every group has a button that tries it: a
 * configuration you cannot try is one you find out about when somebody says
 * they never got their invite.
 */
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../kernel/sync/api';
import { cn } from '../../kernel/design-system/cn';
import { useT, type TranslationKey } from '../../kernel/i18n/i18n';
import { Button } from '../../kernel/design-system/ui/button';
import { Input, Select } from '../../kernel/design-system/ui/field';
import { SectionHeading } from '../../kernel/design-system/ui/section';
import { Chip } from '../../kernel/design-system/ui/chip';
import { Icon } from '../../kernel/design-system/ui/icon';
import { useToast } from '../../kernel/design-system/ui/toast';

type Group = 'mail' | 'telegram' | 'ai' | 'backup';

interface SettingView {
  key: string;
  group: Group;
  kind: 'text' | 'secret' | 'number' | 'bool' | 'choice';
  choices?: string[];
  /** Always empty for a secret — those never leave the server. */
  value: string;
  set: boolean;
  source: 'app' | 'environment' | 'default';
  /** Takes its value from elsewhere while nothing is set here — see `SettingSpec.inherits`. */
  inherits?: boolean;
  /** That value, shown as what applies rather than as something typed. Never a secret's. */
  inherited?: string;
  /** Stored, and sealed under another instance's secret — it has to be typed again. */
  unreadable?: boolean;
}

interface Status {
  mail: { enabled: boolean; transport: string; mode: string; from: string; host: string };
  telegram: { enabled: boolean };
  /** `supportModel` is missing from a server older than the setting: read as unset. */
  ai: { provider: string; model: string; supportModel?: string };
  /** `notices`: written to when a backup fails, and sent no copies. */
  backup: { dir: boolean; places: { kind: 's3' | 'email'; where: string; notices?: boolean }[]; problems: string[] };
}

interface State {
  settings: SettingView[];
  status: Status;
}

const GROUPS: { group: Group; title: TranslationKey; hint: TranslationKey }[] = [
  { group: 'mail', title: 'instance.mail', hint: 'instance.mailHint' },
  { group: 'telegram', title: 'instance.telegram', hint: 'instance.telegramHint' },
  { group: 'ai', title: 'instance.ai', hint: 'instance.aiHint' },
  { group: 'backup', title: 'instance.backup', hint: 'instance.backupHint' },
];

const LABEL: Record<string, TranslationKey> = {
  KOLIBRI_MAIL_TRANSPORT: 'instance.transport',
  KOLIBRI_SMTP_HOST: 'instance.smtpHost',
  KOLIBRI_SMTP_PORT: 'instance.smtpPort',
  KOLIBRI_SMTP_ENCRYPTION: 'instance.smtpEncryption',
  KOLIBRI_SMTP_USER: 'instance.smtpUser',
  KOLIBRI_SMTP_PASS: 'instance.smtpPass',
  KOLIBRI_SMTP_INSECURE: 'instance.smtpInsecure',
  KOLIBRI_MAIL_FROM: 'instance.mailFrom',
  KOLIBRI_MAIL_FROM_NAME: 'instance.mailFromName',
  KOLIBRI_MAIL_REPLY_TO: 'instance.mailReplyTo',
  KOLIBRI_SCALEWAY_SECRET_KEY: 'instance.scalewayKey',
  KOLIBRI_SCALEWAY_PROJECT_ID: 'instance.scalewayProject',
  KOLIBRI_TELEGRAM_BOT_TOKEN: 'instance.botToken',
  KOLIBRI_AI_PROVIDER: 'instance.aiProvider',
  KOLIBRI_AI_API_KEY: 'instance.aiKey',
  KOLIBRI_AI_MODEL: 'instance.aiModel',
  KOLIBRI_AI_SUPPORT_MODEL: 'instance.aiSupportModel',
  KOLIBRI_AI_SUPPORT_CHOOSER_MODEL: 'instance.aiChooserModel',
  KOLIBRI_AI_BASE_URL: 'instance.aiBaseUrl',
  KOLIBRI_AI_OPENROUTER_PROVIDERS: 'instance.aiOpenrouterProviders',
  KOLIBRI_BACKUP_HOUR: 'instance.backupHour',
  KOLIBRI_BACKUP_KEEP: 'instance.backupKeep',
  KOLIBRI_BACKUP_EMAIL: 'instance.backupEmail',
  KOLIBRI_BACKUP_EMAIL_ONLY_FAILURES: 'instance.backupEmailOnlyFailures',
  KOLIBRI_BACKUP_S3_BUCKET: 'instance.backupBucket',
  KOLIBRI_BACKUP_S3_ENDPOINT: 'instance.backupEndpoint',
  KOLIBRI_BACKUP_S3_REGION: 'instance.backupRegion',
  KOLIBRI_BACKUP_S3_ACCESS_KEY: 'instance.backupAccessKey',
  KOLIBRI_BACKUP_S3_SECRET_KEY: 'instance.backupSecretKey',
};

/** What each place a backup can go is called on its chip. */
const PLACE: Record<'dir' | 's3' | 'email', TranslationKey> = {
  dir: 'instance.backupDirectory',
  s3: 'instance.backupBucketChip',
  email: 'instance.backupEmailChip',
};

/** How one place answered the test of the backups. */
interface Tried {
  kind: 's3' | 'email';
  ok: boolean;
  /** Where it is, when it worked; what was said, when it did not. */
  detail: string;
}

/** `null` is "hand this one back to the environment"; a string is a new value. */
type Draft = Record<string, string | null>;

export function InstanceSettings() {
  const t = useT();
  const toast = useToast();
  const [state, setState] = useState<State | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [busy, setBusy] = useState<Group | null>(null);
  const [tried, setTried] = useState<Tried[]>([]);

  const load = () => api.get<State>('/api/instance/settings').then(setState).catch(() => setState(null));
  useEffect(() => {
    void load();
  }, []);

  if (!state) return <p className="text-muted">{t('common.loading')}</p>;

  const save = async (group: Group) => {
    const keys = state.settings.filter((setting) => setting.group === group).map((setting) => setting.key);
    const patch: Draft = {};
    for (const key of keys) if (key in draft) patch[key] = draft[key];
    if (!Object.keys(patch).length) return;
    setBusy(group);
    // A result is about the settings it was taken with.
    if (group === 'backup') setTried([]);
    try {
      setState(await api.post<State>('/api/instance/settings', { settings: patch }));
      setDraft((current) => {
        const next = { ...current };
        for (const key of keys) delete next[key];
        return next;
      });
      toast(t('instance.saved'));
    } catch (error) {
      toast(error instanceof Error ? error.message : t('instance.saveFailed'));
    } finally {
      setBusy(null);
    }
  };

  const test = async (group: Group) => {
    setBusy(group);
    if (group === 'backup') setTried([]);
    try {
      const result = await api.post<{ detail: string; delivered?: boolean; bucket?: string; email?: string; tried?: Tried[] }>(`/api/instance/test/${group}`);
      if (result.tried) { setTried(result.tried); return; }
      toast(
        group === 'mail' ? t('instance.testMailOk', { email: result.detail })
          : group === 'telegram'
            ? result.delivered ? t('instance.testTelegramSent', { bot: result.detail }) : t('instance.testTelegramOk', { bot: result.detail })
            : group === 'backup'
              // A server older than `tried`: the one sentence it has.
              ? [
                result.bucket && t('instance.testBackupBucket', { bucket: result.bucket }),
                result.email && t('instance.testBackupEmail', { email: result.email }),
              ].filter(Boolean).join(' · ')
              : t('instance.testAiOk', { model: result.detail }),
      );
    } catch (error) {
      const places = error instanceof ApiError ? (error.body as { tried?: Tried[] } | null)?.tried : undefined;
      if (places) { setTried(places); return; }
      toast(error instanceof Error ? error.message : t('instance.testFailed'));
    } finally {
      setBusy(null);
      void load();
    }
  };

  return (
    <>
      <p className="text-muted text-body">{t('instance.intro')}</p>

      {GROUPS.map(({ group, title, hint }) => {
        const settings = state.settings.filter((setting) => setting.group === group);
        const changed = settings.some((setting) => setting.key in draft);
        return (
          <section key={group}>
            <SectionHeading>{t(title)}</SectionHeading>
            <div className="mb-2 flex items-center gap-2">
              <GroupState group={group} status={state.status} />
            </div>
            <p className="mb-2.5 text-label text-muted">{t(hint)}</p>

            <div className="flex flex-col gap-2.5 rounded border border-line bg-raised p-3.5">
              {settings.map((setting) => (
                <Field
                  key={setting.key}
                  setting={setting}
                  draft={draft}
                  onChange={(value) => setDraft((current) => ({ ...current, [setting.key]: value }))}
                />
              ))}
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <Button variant="primary" disabled={!changed || busy === group} onClick={() => void save(group)}>
                {t('instance.save')}
              </Button>
              <Button disabled={busy === group} onClick={() => void test(group)}>
                <Icon name="send" size={14} /> {t('instance.test')}
              </Button>
              {changed && <span className="text-label text-muted">{t('instance.unsaved')}</span>}
            </div>
            {/* Always there, so that what appears in it is read out. */}
            {group === 'backup' && (
              <div role="status" className={cn('flex flex-col gap-1', tried.length > 0 && 'mt-2.5')}>
                {tried.map((one) => <TriedRow key={one.kind} tried={one} status={state.status} />)}
              </div>
            )}
          </section>
        );
      })}
    </>
  );
}

/**
 * How one place answered, on a line of its own.
 *
 * It was one sentence in a toast for all of them, and on a failure only of
 * those that failed: a mail provider refusing a `.zip` was all anybody read of
 * a test whose other half had just shown that the bucket works.
 */
function TriedRow({ tried, status }: { tried: Tried; status: Status }) {
  const t = useT();
  const notices = status.backup.places.some((place) => place.kind === tried.kind && place.notices);
  return (
    <p className={cn('flex items-start gap-1.5 text-label', tried.ok ? 'text-soft' : 'text-danger')}>
      <Icon name={tried.ok ? 'check' : 'alert'} size={14} className="mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">
        {!tried.ok
          ? t(tried.kind === 's3' ? 'instance.triedBucketFailed' : 'instance.triedEmailFailed', { detail: tried.detail })
          : tried.kind === 's3'
            ? t('instance.testBackupBucket', { bucket: tried.detail })
            : t(notices ? 'instance.testBackupNotice' : 'instance.testBackupEmail', { email: tried.detail })}
      </span>
    </p>
  );
}

/** What this group adds up to right now, in one chip. */
function GroupState({ group, status }: { group: Group; status: Status }) {
  const t = useT();
  if (group === 'backup') {
    // A chip per place, since any of them is enough and more than one is common.
    const places = [
      ...(status.backup.dir ? ['dir' as const] : []),
      ...status.backup.places.filter((place) => !place.notices).map((place) => place.kind),
    ];
    return (
      <>
        {places.length
          ? places.map((place) => <Chip key={place} tone="on">{t(PLACE[place])}</Chip>)
          : <Chip>{t('instance.off')}</Chip>}
        {/* Beside them and not one of them: it hears about backups and holds none. */}
        {status.backup.places.some((place) => place.notices) && <Chip>{t('instance.backupNoticeChip')}</Chip>}
        {status.backup.problems.map((problem) => (
          <span key={problem} className="truncate text-label text-danger">{problem}</span>
        ))}
      </>
    );
  }
  if (group === 'mail') {
    if (!status.mail.enabled) return <Chip>{t('instance.off')}</Chip>;
    return (
      <>
        <Chip tone="on">{status.mail.transport}</Chip>
        <span className="mono font-mono text-label truncate text-muted">{status.mail.host}</span>
      </>
    );
  }
  if (group === 'telegram') {
    return <Chip tone={status.telegram.enabled ? 'on' : 'default'}>{status.telegram.enabled ? t('instance.on') : t('instance.off')}</Chip>;
  }
  if (status.ai.provider === 'off') return <Chip>{t('instance.off')}</Chip>;
  return (
    <>
      <Chip tone="on">{status.ai.provider}</Chip>
      {status.ai.model && <span className="mono font-mono text-label truncate text-muted">{status.ai.model}</span>}
      {/* Said only when it differs: the same model twice is one fact. */}
      {status.ai.supportModel && status.ai.supportModel !== status.ai.model && (
        <span className="mono font-mono text-label truncate text-muted">{t('instance.aiSupportChip')}: {status.ai.supportModel}</span>
      )}
    </>
  );
}

function Field({
  setting, draft, onChange,
}: {
  setting: SettingView;
  draft: Draft;
  onChange: (value: string | null) => void;
}) {
  const t = useT();
  const edited = setting.key in draft;
  const current = edited ? draft[setting.key] : null;
  // A pair of buttons is a group and not a label's one control: inside a label,
  // the first of them was named after the whole field, and a click on the words
  // pressed it — which for these is "Yes".
  const pair = setting.kind === 'bool';
  const Wrap = pair ? 'div' : 'label';

  return (
    <Wrap className="flex flex-col gap-1" {...(pair ? { role: 'group', 'aria-label': t(LABEL[setting.key]) } : {})}>
      <span className="flex flex-wrap items-baseline gap-2">
        <span className="text-label font-medium text-soft">{t(LABEL[setting.key])}</span>
        {/* The variable's own name, because it is what the documentation, the
            compose file and `.env.example` all call this — and somebody moving
            a setting from one to the other should not have to guess. */}
        <span className="mono font-mono text-caption text-muted">{setting.key}</span>
        {setting.source === 'environment' && !edited && (
          <span className="text-caption text-muted">{t('instance.fromEnvironment')}</span>
        )}
        {setting.inherits && setting.source === 'default' && setting.set && !edited && (
          <span className="text-caption text-muted">{t('instance.inherited')}</span>
        )}
      </span>

      {setting.kind === 'choice' ? (
        // "Automatic" is what nothing-was-chosen looks like, and it is only
        // honest while nothing *has* been: a server started with
        // `KOLIBRI_SMTP_ENCRYPTION=none` has to read as none here, or the
        // screen quietly disagrees with the connection it is describing.
        <Select
          value={edited ? current ?? '' : setting.source === 'default' ? '' : setting.value}
          onChange={(event) => onChange(event.target.value || null)}
        >
          <option value="">{t('instance.automatic')}</option>
          {(setting.choices ?? []).map((choice) => <option key={choice} value={choice}>{choice}</option>)}
        </Select>
      ) : setting.kind === 'bool' ? (
        <div className="flex items-center gap-1.5">
          {['true', 'false'].map((option) => {
            const active = (edited ? current : setting.value) === option;
            return (
              <button
                key={option}
                type="button"
                aria-pressed={active}
                className={cn(
                  'rounded-sm border border-line px-2.5 py-1 text-label',
                  active ? 'border-accent bg-accent-soft text-accent' : 'text-soft',
                )}
                onClick={() => onChange(option)}
              >
                {t(option === 'true' ? 'instance.yes' : 'instance.no')}
              </button>
            );
          })}
        </div>
      ) : (
        <span className="flex items-center gap-1.5">
          <Input
            type={setting.kind === 'secret' ? 'password' : setting.kind === 'number' ? 'number' : 'text'}
            autoComplete={setting.kind === 'secret' ? 'new-password' : 'off'}
            // A stored secret is shown as the fact that it exists, never as
            // its length: the field is empty, and leaving it empty keeps it.
            placeholder={setting.kind === 'secret'
              ? (!setting.set ? t('instance.secretUnset')
                : setting.inherits && setting.source === 'default' ? t('instance.secretInherited') : t('instance.secretSet'))
              : setting.inherited ?? ''}
            value={edited ? current ?? '' : setting.kind === 'secret' ? '' : setting.value}
            onChange={(event) => onChange(event.target.value)}
          />
          {/* Only where there is something here to clear. A value that came
              from the environment or from a default cannot be cleared from
              this screen, and a × that did nothing would say otherwise. */}
          {setting.source === 'app' && (
            <Button
              variant="ghost"
              size="iconSm"
              title={t('instance.clear')}
              aria-label={t('instance.clear')}
              onClick={() => onChange(null)}
            >
              <Icon name="close" size={14} />
            </Button>
          )}
        </span>
      )}
      {/* A secret that arrived with a restore from another instance reads as
          empty, and without this line it looked like one nobody had ever
          typed — while the bucket it belonged to quietly stopped taking
          backups. */}
      {setting.unreadable && !edited && (
        <span className="text-label text-danger">{t('instance.unreadable')}</span>
      )}
    </Wrap>
  );
}
