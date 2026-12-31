import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Header, THEME_KEY, useTheme } from '../../../kernel/design-system/chrome';
import { Avatar } from '../../../kernel/design-system/ui/avatar';
import { Empty } from '../../../kernel/design-system/ui/empty';
import { Icon } from '../../../kernel/design-system/ui/icon';
import { Sheet, useConfirm } from '../../../kernel/design-system/ui/sheet';
import { failure, useAction, useToast } from '../../../kernel/design-system/ui/toast';
import { GuideHint } from '../../guide/hint';
import { api } from '../../../kernel/sync/api';
import { addressOf, publicOrigin } from '../../../kernel/sync/server';
import { relativeTime } from '../../../kernel/design-system/format';
import { useFeature, useRunsWorkspace, useSeesMoney, useSession } from '../../../kernel/identity/session';
import { AutomationSettings } from '../../automation/settings';
import { RuleMessages } from '../../automation/rule-messages';
import { Trash } from '../../trash/trash';
import { AuditLog } from '../admin';
import { Webhooks } from '../../../adapters/webhooks/hooks';
import { tokenScope } from '../tokens';
import { Backups, PersonalExport, WorkspaceTransfer } from '../../../adapters/transfer/data';
import { Sessions, TwoFactor } from '../../../kernel/identity/security';
import { downscale } from '../../../kernel/files/uploads';
import { LOCALE_NAMES, UNREVIEWED, currentLocale, localeLabel, roleKey, useI18n, useT, type Locale, type TranslationKey, type Translate } from '../../../kernel/i18n/i18n';
import { PushToggle } from '../../../adapters/push/push';
import { Button } from '../../../kernel/design-system/ui/button';
import { buttonVariants } from '../../../kernel/design-system/ui/button';
import { Segmented, SegmentedItem } from '../../../kernel/design-system/ui/segmented';
import { cn } from '../../../kernel/design-system/cn';
import { Input, Select, Textarea, checkRow, formField } from '../../../kernel/design-system/ui/field';
import { SectionHeading } from '../../../kernel/design-system/ui/section';
import { RateSettings } from '../../time/rates';
import { PageStatusSettings } from '../../pages/status';
import { PageTypeSettings } from '../../pages/organise';
import { WorkspaceLabelSettings } from '../../pages/labels';
import { MergeLabels } from '../../planning/merge-labels';
import { MailboxSettings } from '../../mail/settings';
import { WidgetSettings } from '../../support/settings';
import { WorkspaceAiUsage } from '../../ai-review/usage';
import { Chip, chipVariants } from '../../../kernel/design-system/ui/chip';
import { TelegramConnection } from '../../../adapters/telegram/telegram';
import { InstanceSettings } from '../instance';
import { useTabStrip } from '../../../kernel/design-system/tab-strip';
import { TabButton, TabList } from '../../../kernel/design-system/ui/tabs';
import { useMinute } from '../../../kernel/design-system/minute';
import { pageBody } from '../../../kernel/design-system/ui/page';

type Tab = 'profile' | 'notifications' | 'workspace' | 'members' | 'rates' | 'mailboxes' | 'widgets' | 'automation' | 'api' | 'data' | 'instance';

const TAB_KEY: Record<Tab, TranslationKey> = {
  profile: 'settings.tabProfile', notifications: 'settings.tabNotifications',
  workspace: 'settings.tabWorkspace', members: 'settings.tabMembers', rates: 'settings.tabRates',
  mailboxes: 'settings.tabMailboxes', widgets: 'settings.tabWidgets',
  automation: 'settings.tabAutomation', api: 'settings.tabApi', data: 'settings.tabData',
  instance: 'settings.tabInstance',
};

const ROLES = ['owner', 'admin', 'member', 'guest'] as const;

export function Settings() {
  const t = useT();
  const { session } = useSession();
  const [params, setParams] = useSearchParams();
  // `?tab=members` so the setup checklist can point at the screen it names.
  const requested = params.get('tab');
  const [tab, setTab] = useState<Tab>(() => (requested && requested in TAB_KEY ? requested as Tab : 'profile'));
  const strip = useTabStrip(tab);
  /**
   * The relay, the bot token and the model key belong to the server, so the
   * tab belongs to whoever holds the server — not to an owner of a workspace
   * inside it. The API refuses either way; this keeps the screen from offering
   * something that would only answer 403.
   */
  const instanceAdmin = !!session?.instanceAdmin;
  // Rates are owners' and admins' — and a workspace that does not track time
  // has nothing to apply one to, so the tab is not offered either.
  const seesMoney = useSeesMoney();
  const time = useFeature('time');
  // A tab for a feature nobody switched on is a tab that answers 403 — the same
  // reason the rates tab asks about `time`.
  const mail = useFeature('mail');
  const support = useFeature('support');
  const runs = useRunsWorkspace();
  const tabs = (Object.keys(TAB_KEY) as Tab[])
    .filter((name) => name !== 'instance' || instanceAdmin)
    .filter((name) => name !== 'rates' || (seesMoney && time))
    .filter((name) => name !== 'mailboxes' || mail)
    .filter((name) => name !== 'widgets' || (support && runs));

  const choose = (next: Tab) => {
    setTab(next);
    setParams(next === 'profile' ? {} : { tab: next }, { replace: true });
  };
  return (
    <>
      <Header
        title={t('settings.title')}
        tabs={(
          <TabList ref={strip} className="tabs">
            {tabs.map((name) => (
              <TabButton key={name} active={tab === name} onClick={() => choose(name)}>
                {t(TAB_KEY[name])}
              </TabButton>
            ))}
          </TabList>
        )}
      />
      <div className={pageBody} style={{ maxWidth: 680 }}>
        {tab === 'profile' && <Profile />}
        {tab === 'notifications' && <Notifications />}
        {tab === 'workspace' && <WorkspaceSettings />}
        {tab === 'members' && <Members />}
        {tab === 'rates' && seesMoney && time && <RateSettings />}
        {tab === 'mailboxes' && mail && <MailboxSettings />}
        {tab === 'widgets' && support && runs && <WidgetSettings />}
        {tab === 'automation' && <Automation />}
        {tab === 'api' && <ApiSettings />}
        {tab === 'data' && <DataSettings onRules={() => setTab('automation')} />}
        {tab === 'instance' && instanceAdmin && <InstanceSettings />}
      </div>
    </>
  );
}

/**
 * Rules, buttons and templates, and below them the connections a rule is set
 * off by or sends out on. Composed here because the rules lean on no adapter.
 */
function Automation() {
  const webhooks = useRef<HTMLElement>(null);
  // `#webhooks`: the builder links here from a list of connections with nothing in it.
  useEffect(() => { if (window.location.hash === '#webhooks') webhooks.current?.scrollIntoView(); }, []);
  return (
    <>
      <AutomationSettings />
      <div className="my-2 h-px bg-line" style={{ margin: '22px 0' }} />
      <section id="webhooks" ref={webhooks}><Webhooks /></section>
    </>
  );
}

/* --------------------------------------------------------------- profile */

function Profile() {
  const { t, locale, setLocale } = useI18n();
  const { user, refresh, workspaceId } = useSession();
  const [theme, setTheme] = useTheme();
  const toast = useToast();
  const [name, setName] = useState(user?.name ?? '');
  const [bio, setBio] = useState(user?.bio ?? '');
  const [passwords, setPasswords] = useState({ current: '', next: '' });
  const [uploading, setUploading] = useState(false);
  const action = useAction();

  return (
    <>
      <div className="flex items-center gap-2 mb-[18px]">
        <Avatar user={user ?? undefined} size={48} />
        <div className="flex-1 min-w-0">
          <strong>{user?.name}</strong>
          <div className="text-muted text-label">{user?.email}</div>
        </div>
        <label className={buttonVariants({ size: 'sm' })}>
          {uploading ? t('editor.uploading') : t('profile.changePicture')}
          <input
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file || !workspaceId) return;
              setUploading(true);
              try {
                // Through the same downscale as an inline image: a 4 MB photo
                // as a 24px avatar is bytes nobody asked for.
                const result = await api.upload(workspaceId, await downscale(file, 256), file.name);
                await api.patch('/api/me', { avatar_url: result.url });
                await refresh();
                toast(t('profile.pictureChanged'));
              } catch (error) {
                toast(error instanceof Error ? error.message : String(error));
              } finally {
                setUploading(false);
              }
            }}
          />
        </label>
        {user?.avatar_url && (
          <Button variant="ghost" size="sm" disabled={action.busy}
            onClick={() => void action.run(async () => {
              await api.patch('/api/me', { avatar_url: null });
              await refresh();
            })}
          >
            {t('profile.removePicture')}
          </Button>
        )}
      </div>

      <div className={formField}>
        <label htmlFor="me-name">{t('profile.displayName')}</label>
        <Input id="me-name" value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className={formField}>
        <label htmlFor="me-bio">{t('profile.bio')}</label>
        <Textarea id="me-bio" style={{ minHeight: 70 }} value={bio ?? ''} onChange={(event) => setBio(event.target.value)} />
      </div>
      <Button variant="primary" disabled={action.busy}
        onClick={() => void action.run(async () => {
          await api.patch('/api/me', { name, bio });
          await refresh();
          toast(t('profile.saved'));
        })}
      >
        {t('profile.save')}
      </Button>

      <SectionHeading>{t('profile.language')}</SectionHeading>
      <Select
        style={{ maxWidth: 220 }}
        value={locale}
        aria-label={t('profile.language')}
        onChange={async (event) => {
          const next = event.target.value as Locale;
          setLocale(next);
          // The server needs it too: notification emails are written per recipient.
          await api.patch('/api/me', { locale: next }).catch(() => undefined);
          await refresh();
        }}
      >
        {(Object.keys(LOCALE_NAMES) as Locale[]).map((value) => <option key={value} value={value}>{localeLabel(value)}</option>)}
      </Select>
      <span className="text-label text-muted mt-1" style={{ display: 'block' }}>{t('profile.languageHint')}</span>
      {/* Said where it is chosen, so nobody finds out from an odd sentence
          three screens later. */}
      {UNREVIEWED[locale] && (
        <span className="text-label text-danger mt-0.5" style={{ display: 'block' }}>{t('profile.languageUnreviewed')}</span>
      )}

      <SectionHeading>{t('profile.appearance')}</SectionHeading>
      <Segmented>
        {(['system', 'light', 'dark'] as const).map((option) => (
          <SegmentedItem key={option} pressed={theme === option} onClick={() => setTheme(option)}>
            <Icon name={option === 'dark' ? 'moon' : option === 'light' ? 'sun' : 'settings'} size={14} />
            {t(THEME_KEY[option])}
          </SegmentedItem>
        ))}
      </Segmented>

      <SectionHeading>{t('profile.password')}</SectionHeading>
      <div className="flex items-center gap-2 flex-wrap">
        {/* Named as well as hinted. The placeholder is gone as soon as the
            first character is typed, which is precisely when somebody checking
            "which box am I in" most needs to be told. */}
        <Input type="password" placeholder={t('profile.currentPassword')} autoComplete="current-password"
          aria-label={t('profile.currentPassword')}
          style={{ maxWidth: 220 }} value={passwords.current}
          onChange={(event) => setPasswords({ ...passwords, current: event.target.value })}
        />
        <Input type="password" placeholder={t('profile.newPassword')} autoComplete="new-password"
          aria-label={t('profile.newPassword')}
          style={{ maxWidth: 220 }} value={passwords.next}
          onChange={(event) => setPasswords({ ...passwords, next: event.target.value })}
        />
        <Button
          disabled={passwords.next.length < 8}
          onClick={async () => {
            try {
              await api.post('/api/me/password', passwords);
              setPasswords({ current: '', next: '' });
              toast(t('profile.passwordChanged'));
            } catch (err) {
              toast(err instanceof Error ? err.message : t('profile.passwordFailed'));
            }
          }}
        >
          {t('profile.changePassword')}
        </Button>
      </div>

      <TwoFactor />
      <Sessions />
    </>
  );
}

/* --------------------------------------------------------- notifications */

interface MailStatus {
  enabled: boolean;
  /** 'test-inbox' means a capture tool — delivered, but nobody receives it. */
  mode: 'off' | 'relay' | 'scaleway' | 'test-inbox';
  transport: 'off' | 'smtp' | 'scaleway';
  host: string | null;
  /** How the SMTP connection is protected; null when mail goes over the API. */
  encryption: 'none' | 'starttls' | 'tls' | null;
  from: string;
  batchSeconds: number;
  pending: number;
  preference: 'all' | 'important' | 'none';
}

const PREFERENCES: { value: MailStatus['preference']; label: TranslationKey; hint: TranslationKey }[] = [
  { value: 'all', label: 'notify.all', hint: 'notify.allHint' },
  { value: 'important', label: 'notify.important', hint: 'notify.importantHint' },
  { value: 'none', label: 'notify.none', hint: 'notify.noneHint' },
];

const batchWindow = (t: Translate, seconds: number): string => {
  if (seconds < 60) return t('notify.windowSeconds', { count: seconds });
  const minutes = Math.round(seconds / 60);
  return minutes === 1 ? t('notify.windowMinute') : t('notify.windowMinutes', { count: minutes });
};

/**
 * Addresses the instance has stopped writing to.
 *
 * Shown rather than hidden, because "they never got the invite" is otherwise an
 * unanswerable question — and clearable, because a full mailbox is temporary
 * and the person it happened to is the one who knows it is fixed.
 */
function Suppressions() {
  const t = useT();
  const toast = useToast();
  const [rows, setRows] = useState<{ email: string; reason: string; detail: string | null }[]>([]);
  const [failed, setFailed] = useState('');
  const action = useAction();

  const load = () => api.get<any[]>('/api/mail/suppressions')
    .then((list) => { setRows(list); setFailed(''); })
    .catch((error) => setFailed(failure(error, t)));
  useEffect(() => { void load(); }, []);

  if (!rows.length && !failed) return null;

  return (
    <>
      <SectionHeading>{t('mail.suppressed')}</SectionHeading>
      <p className="text-label text-muted mb-2">{t('mail.suppressedHint')}</p>
      {failed && <p className="text-label text-danger">{t('common.loadFailed', { reason: failed })}</p>}
      {rows.map((row) => (
        <div className="flex items-center gap-2" key={row.email} style={{ gap: 8, padding: '5px 0' }}>
          <span className="flex-1 min-w-0 truncate text-body">{row.email}</span>
          <span className="text-muted text-label" title={row.detail ?? ''}>{row.reason}</span>
          <Button size="sm" disabled={action.busy}
            onClick={() => void action.run(async () => {
              await api.delete(`/api/mail/suppressions/${encodeURIComponent(row.email)}`);
              toast(t('notify.saved'));
              void load();
            })}
          >
            {t('mail.allowAgain')}
          </Button>
        </div>
      ))}
    </>
  );
}

function Notifications() {
  const t = useT();
  const toast = useToast();
  const [status, setStatus] = useState<MailStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const { user } = useSession();
  const [digest, setDigest] = useState<string>(user?.digest ?? 'off');

  const [failed, setFailed] = useState('');

  const load = () => api.get<MailStatus>('/api/mail/status')
    .then((next) => { setStatus(next); setFailed(''); })
    .catch((error) => setFailed(failure(error, t)));
  useEffect(() => {
    load();
  }, []);

  const choose = async (preference: MailStatus['preference']) => {
    setStatus((current) => (current ? { ...current, preference } : current));
    await api.patch('/api/me', { email_prefs: preference });
    toast(t('notify.saved'));
  };

  return (
    <>
      <p className="text-muted text-body">
        {t('notify.intro', { window: batchWindow(t, status?.batchSeconds ?? 120) })}
      </p>

      <SectionHeading>{t('notify.digest')}</SectionHeading>
      <p className="text-label text-muted mb-2">{t('notify.digestHint')}</p>
      <div className="flex items-center flex-wrap gap-1.5 mb-1.5">
        {(['off', 'daily', 'weekly'] as const).map((option) => (
          <button
            key={option}
            className={cn(buttonVariants({ size: 'sm' }), digest === option && 'bg-active text-fg')}
            style={digest === option ? { background: 'var(--bg-active)' } : undefined}
            aria-pressed={digest === option}
            onClick={async () => {
              setDigest(option);
              await api.patch('/api/me', { digest: option });
              toast(t('notify.saved'));
            }}
          >
            {t(option === 'off' ? 'notify.digestOff' : option === 'daily' ? 'notify.digestDaily' : 'notify.digestWeekly')}
          </button>
        ))}
      </div>

      <SectionHeading>{t('notify.emailAbout')}</SectionHeading>
      <div className="flex flex-col gap-1.5">
        {PREFERENCES.map((option) => (
          <button
            key={option.value}
            className="rounded border border-line bg-raised p-3.5"
            style={{
              textAlign: 'left',
              borderColor: status?.preference === option.value ? 'var(--accent)' : 'var(--line)',
              cursor: 'pointer',
            }}
            onClick={() => void choose(option.value)}
          >
            <div className="flex items-center gap-2">
              <strong className="flex-1 min-w-0">{t(option.label)}</strong>
              {status?.preference === option.value && <Icon name="check" size={15} />}
            </div>
            <span className="text-muted text-label">{t(option.hint)}</span>
          </button>
        ))}
      </div>

      <PushToggle />

      <TelegramConnection />
      <RuleMessages />

      <Suppressions />

      <SectionHeading>{t('notify.delivery')}</SectionHeading>
      {status?.mode === 'test-inbox' && (
        <div
          className="rounded border border-line bg-raised p-3.5"
          style={{ marginBottom: 10, borderColor: 'var(--warn)', background: 'color-mix(in srgb, var(--warn) 8%, transparent)' }}
        >
          <div className="flex items-center gap-2 mb-1" style={{ gap: 7 }}>
            <Icon name="bell" size={15} />
            <strong>{t('notify.captureTitle')}</strong>
          </div>
          <span className="text-soft text-label">
            {t('notify.captureBody', { host: status.host ?? '' })}
          </span>
        </div>
      )}
      {status?.enabled ? (
        <>
          <div className="rounded border border-line bg-raised p-3.5 mb-2.5">
            <div className="flex items-center gap-2">
              <span className="flex-1 min-w-0">{t(status.transport === 'scaleway' ? 'notify.api' : 'notify.relay')}</span>
              <strong className="mono font-mono text-label">{status.host}</strong>
              {/* Said where somebody would look for it: an unencrypted relay is
                  a deliberate choice for a capture inbox and a mistake
                  everywhere else, and the settings screen is the only place it
                  is ever visible. */}
              {status.encryption === 'none' && (
                <span className={chipVariants()} style={{ color: 'var(--warn)' }}>{t('notify.noEncryption')}</span>
              )}
              {status.mode === 'test-inbox' && <span className={chipVariants()} style={{ color: 'var(--warn)' }}>{t('notify.captureChip')}</span>}
            </div>
            <div className="flex items-center gap-2"><span className="flex-1 min-w-0">{t('notify.sender')}</span><strong className="mono font-mono text-label">{status.from}</strong></div>
            <div className="flex items-center gap-2"><span className="flex-1 min-w-0">{t('notify.queued')}</span><strong>{status.pending}</strong></div>
          </div>
          <Button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const result = await api.post<{ to: string }>('/api/mail/test');
                toast(t('notify.testSent', { email: result.to }));
              } catch (err) {
                toast(err instanceof Error ? err.message : t('notify.testFailed'));
              } finally {
                setBusy(false);
                load();
              }
            }}
          >
            <Icon name="send" size={14} /> {t('notify.sendTest')}
          </Button>
        </>
      ) : failed ? (
        <p className="text-label text-danger">{t('common.loadFailed', { reason: failed })}</p>
      ) : (
        <Empty
          icon="mail"
          title={t('notify.noRelayTitle')}
          hint={t('notify.noRelayHint')}
          guide="collab"
        />
      )}
    </>
  );
}

/* ------------------------------------------------------------- workspace */

function WorkspaceSettings() {
  const t = useT();
  const { session, workspaceId, role, refresh, setWorkspace } = useSession();
  const toast = useToast();
  const workspace = session?.workspaces.find((w) => w.id === workspaceId);
  const [name, setName] = useState(workspace?.name ?? '');
  const [creating, setCreating] = useState('');
  /** Whether this server can reach a model at all — see `task-review.tsx`. */
  const [aiProvider, setAiProvider] = useState<string | null>(null);

  useEffect(() => setName(workspace?.name ?? ''), [workspace?.name]);
  useEffect(() => {
    api.config().then((config) => setAiProvider(config.ai?.provider ?? null)).catch(() => setAiProvider(null));
  }, []);
  const canEdit = role === 'owner' || role === 'admin';
  const action = useAction();

  return (
    <>
      <div className={formField}>
        <label htmlFor="ws-name">{t('workspace.name')}</label>
        <Input id="ws-name" value={name} disabled={!canEdit} onChange={(event) => setName(event.target.value)} />
        {!canEdit && <span className="text-label text-muted">{t('workspace.adminOnly')}</span>}
      </div>
      <Button variant="primary" disabled={!canEdit || action.busy}
        onClick={() => void action.run(async () => {
          await api.patch(`/api/workspaces/${workspaceId}`, { name });
          await refresh();
          toast(t('workspace.updated'));
        })}
      >
        {t('action.save')}
      </Button>

      {/* Off by default and switched on here, because until an estimate carries
          a unit there is nothing to compare the logged time against — see
          `WorkspaceFeatures` in the registry. */}
      <SectionHeading>{t('workspace.features')}</SectionHeading>
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={!!workspace?.features?.time}
          disabled={!canEdit}
          onChange={async (event) => {
            await api.patch(`/api/workspaces/${workspaceId}`, { features: { time: event.target.checked } });
            await refresh();
            toast(t('workspace.updated'));
          }}
        />
        <span>
          <span>{t('workspace.featureTime')}</span>
          <span className="text-label text-muted">{t('workspace.featureTimeHint')}</span>
        </span>
      </label>

      {/* The estate. Independent of budgets on purpose: what runs where is
          worth writing down whether or not anybody is costing it, and the two
          only meet when both are on. */}
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={!!workspace?.features?.infrastructure}
          disabled={!canEdit}
          onChange={async (event) => {
            await api.patch(`/api/workspaces/${workspaceId}`, { features: { infrastructure: event.target.checked } });
            await refresh();
            toast(t('workspace.updated'));
          }}
        />
        <span>
          <span>{t('workspace.featureEstate')}</span>
          <span className="text-label text-muted">{t('workspace.featureEstateHint')}</span>
        </span>
      </label>

      {/* Off by default like the rest, and for a reason of its own: money is
          the one thing here that everybody in a workspace can see the moment
          it exists. Turning it off hides the screens; the figures stay. */}
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={!!workspace?.features?.budget}
          disabled={!canEdit}
          onChange={async (event) => {
            await api.patch(`/api/workspaces/${workspaceId}`, { features: { budget: event.target.checked } });
            await refresh();
            toast(t('workspace.updated'));
          }}
        />
        <span>
          <span>{t('workspace.featureBudget')}</span>
          <span className="text-label text-muted">{t('workspace.featureBudgetHint')}</span>
        </span>
      </label>

      {/* Beside budgets and independent of them: a budget is money the
          organisation has decided to spend, a product is money it hopes to take
          in, and a team modelling what it sells is not thereby tracking what it
          spends. The two meet in one word — the cost category. */}
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={!!workspace?.features?.products}
          disabled={!canEdit}
          onChange={async (event) => {
            await api.patch(`/api/workspaces/${workspaceId}`, { features: { products: event.target.checked } });
            await refresh();
            toast(t('workspace.updated'));
          }}
        />
        <span>
          <span>{t('workspace.featureProducts')}</span>
          <span className="text-label text-muted">{t('workspace.featureProductsHint')}</span>
        </span>
      </label>

      {/* Independent of everything else, and the only switch here that is a
          promise rather than a preference: a half-adopted vault — three keys in
          it and eleven still in the handbook — is worse than none, because it
          makes people believe the handbook has been cleaned up. */}
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={!!workspace?.features?.secrets}
          disabled={!canEdit}
          onChange={async (event) => {
            await api.patch(`/api/workspaces/${workspaceId}`, { features: { secrets: event.target.checked } });
            await refresh();
            toast(t('workspace.updated'));
          }}
        />
        <span>
          <span>{t('workspace.featureSecrets')}</span>
          <span className="text-label text-muted">{t('workspace.featureSecretsHint')}</span>
        </span>
      </label>

      {/* Independent of the other three. A team measuring lead time is not
          thereby costing servers; the only thing KPIs borrow from elsewhere is
          the milestone, which every workspace already has. */}
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={!!workspace?.features?.kpi}
          disabled={!canEdit}
          onChange={async (event) => {
            await api.patch(`/api/workspaces/${workspaceId}`, { features: { kpi: event.target.checked } });
            await refresh();
            toast(t('workspace.updated'));
          }}
        />
        <span>
          <span>{t('workspace.featureKpi')}</span>
          <span className="text-label text-muted">{t('workspace.featureKpiHint')}</span>
        </span>
      </label>

      {/* A vote is a social instrument before it is a feature, which is why it
          gets a switch of its own rather than arriving with the tasks: a team
          that has not decided how it decides will use one to avoid a
          conversation. */}
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={!!workspace?.features?.decisions}
          disabled={!canEdit}
          onChange={async (event) => {
            await api.patch(`/api/workspaces/${workspaceId}`, { features: { decisions: event.target.checked } });
            await refresh();
            toast(t('workspace.updated'));
          }}
        />
        <span>
          <span>{t('workspace.featureDecisions')}</span>
          <span className="text-label text-muted">{t('workspace.featureDecisionsHint')}</span>
        </span>
      </label>

      {/* Meetings are for members: a guest is on a project, not in the room
          where the projects are compared, and the agenda never reaches a
          guest's device. Saying so here is cheaper than the surprise. */}
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={!!workspace?.features?.meetings}
          disabled={!canEdit}
          onChange={async (event) => {
            await api.patch(`/api/workspaces/${workspaceId}`, { features: { meetings: event.target.checked } });
            await refresh();
            toast(t('workspace.updated'));
          }}
        />
        <span>
          <span>{t('workspace.featureMeetings')}</span>
          <span className="text-label text-muted">{t('workspace.featureMeetingsHint')}</span>
        </span>
      </label>

      {/* Incidents are for members too: a record of what broke, what it cost
          and why is a sentence about the company, and it never reaches a
          guest's device. Saying so here is cheaper than the surprise. */}
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={!!workspace?.features?.incidents}
          disabled={!canEdit}
          onChange={async (event) => {
            await api.patch(`/api/workspaces/${workspaceId}`, { features: { incidents: event.target.checked } });
            await refresh();
            toast(t('workspace.updated'));
          }}
        />
        <span>
          <span>{t('workspace.featureIncidents')}</span>
          <span className="text-label text-muted">{t('workspace.featureIncidentsHint')}</span>
        </span>
      </label>

      <label className={checkRow}>
        <input
          type="checkbox"
          checked={!!workspace?.features?.testing}
          disabled={!canEdit}
          onChange={async (event) => {
            await api.patch(`/api/workspaces/${workspaceId}`, { features: { testing: event.target.checked } });
            await refresh();
            toast(t('workspace.updated'));
          }}
        />
        <span>
          <span>{t('workspace.featureTesting')}</span>
          <span className="text-label text-muted">{t('workspace.featureTestingHint')}</span>
        </span>
      </label>

      {/* The switch with the most behind it: turning it on means this instance
          holds a credential to somebody else's mail server and a copy of what
          is in it. Switching it off hides the screens and stops MCP reading;
          only disconnecting a mailbox deletes the copy. */}
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={!!workspace?.features?.mail}
          disabled={!canEdit}
          onChange={async (event) => {
            await api.patch(`/api/workspaces/${workspaceId}`, { features: { mail: event.target.checked } });
            await refresh();
            toast(t('workspace.updated'));
          }}
        />
        <span>
          <span>{t('workspace.featureMail')}</span>
          <span className="text-label text-muted">{t('workspace.featureMailHint')}</span>
        </span>
      </label>

      {/* The first switch that lets people outside the workspace write to it
          live. Off closes every widget at once; the conversations stay. */}
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={!!workspace?.features?.support}
          disabled={!canEdit}
          onChange={async (event) => {
            await api.patch(`/api/workspaces/${workspaceId}`, { features: { support: event.target.checked } });
            await refresh();
            toast(t('workspace.updated'));
          }}
        />
        <span>
          <span>{t('workspace.featureSupport')}</span>
          <span className="text-label text-muted">{t('workspace.featureSupportHint')}</span>
        </span>
      </label>

      {/* The workspace half of the two switches a review needs. The other half
          is a key in the environment, which is not a thing an admin can set
          from here — so when there is no model the row says who to ask rather
          than offering a switch that would do nothing. */}
      <label className={checkRow}>
        <input
          type="checkbox"
          checked={!!workspace?.features?.ai}
          disabled={!canEdit || !aiProvider}
          onChange={async (event) => {
            await api.patch(`/api/workspaces/${workspaceId}`, { features: { ai: event.target.checked } });
            await refresh();
            toast(t('workspace.updated'));
          }}
        />
        <span>
          <span>{t('workspace.featureAi')}</span>
          <span className="text-label text-muted">
            {aiProvider
              ? t('workspace.featureAiHint', { provider: aiProvider })
              : t('workspace.featureAiUnset')}
          </span>
        </span>
      </label>
      {/* What the switch spends, for whoever decides whether it stays on. */}
      {canEdit && aiProvider && workspaceId && <WorkspaceAiUsage workspaceId={workspaceId} />}

      <SectionHeading>{t('workspace.yours')}</SectionHeading>
      {session?.workspaces.map((entry) => (
        <div className="flex items-center gap-2" key={entry.id} style={{ padding: '6px 0', borderTop: '1px solid var(--line)' }}>
          <span className="flex-1 min-w-0">{entry.name}</span>
          <Chip>{t(roleKey(entry.role))}</Chip>
          {entry.id !== workspaceId && <Button size="sm" onClick={() => setWorkspace(entry.id)}>{t('workspace.switch')}</Button>}
        </div>
      ))}

      <SectionHeading>{t('workspace.new')}</SectionHeading>
      <div className="flex items-center gap-2">
        <Input placeholder={t('common.name')} value={creating} onChange={(event) => setCreating(event.target.value)} />
        <Button
          disabled={!creating.trim() || action.busy}
          onClick={() => void action.run(async () => {
            const result = await api.post<any>('/api/workspaces', { name: creating });
            setCreating('');
            await refresh();
            setWorkspace(result.workspace.id);
            toast(t('workspace.created'));
          })}
        >
          {t('action.create')}
        </Button>
      </div>

      <PageStatusSettings />
      <PageTypeSettings />
      <WorkspaceLabelSettings><MergeLabels /></WorkspaceLabelSettings>
    </>
  );
}

/* --------------------------------------------------------------- members */

function Members() {
  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`
  const t = useT();
  const { workspaceId, role } = useSession();
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const [members, setMembers] = useState<any[]>([]);
  const [invites, setInvites] = useState<any[]>([]);
  const [failed, setFailed] = useState('');
  const action = useAction();
  const canManage = role === 'owner' || role === 'admin';

  // A failed load says so; an empty list would read as "nobody is in this workspace" (UX-08).
  const load = () => {
    setFailed('');
    api.members(workspaceId).then(setMembers).catch((error) => setFailed(failure(error, t)));
    if (canManage) api.invites(workspaceId).then(setInvites).catch((error) => setFailed(failure(error, t)));
  };
  useEffect(() => {
    load();
  }, [workspaceId, canManage]);

  return (
    <>
      {failed && <p className="text-label text-danger">{t('common.loadFailed', { reason: failed })}</p>}
      {members.map((member) => (
        <div className="flex items-center gap-2" key={member.user_id} style={{ padding: '8px 0', borderTop: '1px solid var(--line)' }}>
          <Avatar user={{ id: member.user_id, name: member.name, avatar_url: member.avatar_url }} size={30} />
          <div className="flex-1 min-w-0">
            <div className="truncate">{member.name}</div>
            <div className="text-muted truncate text-label">{member.email}</div>
          </div>
          {member.last_seen_at && <span className="text-muted text-caption">{relativeTime(member.last_seen_at)}</span>}
          {canManage ? (
            <Select style={{ width: 110 }} value={member.role} disabled={action.busy}
              onChange={(event) => {
                const next = event.target.value;
                void action.run(async () => {
                  await api.patch(`/api/workspaces/${workspaceId}/members/${member.user_id}`, { role: next });
                  load();
                });
              }}
            >
              {ROLES.map((option) => <option key={option} value={option}>{t(roleKey(option))}</option>)}
            </Select>
          ) : (
            <Chip>{t(roleKey(member.role))}</Chip>
          )}
          {canManage && (
            <Button
              variant="ghost" size="iconSm"
              // A bin icon on a row, announcing as "button". Naming the person
              // as well as the verb matters here more than anywhere: the rows
              // are identical to a screen reader otherwise.
              aria-label={`${t('action.remove')} — ${member.name}`}
              title={`${t('action.remove')} — ${member.name}`}
              disabled={action.busy}
              onClick={async () => {
                if (!(await confirm(t('members.remove', { name: member.name }), t('action.remove')))) return;
                await action.run(async () => {
                  await api.delete(`/api/workspaces/${workspaceId}/members/${member.user_id}`);
                  load();
                });
              }}
            >
              <Icon name="trash" size={14} />
            </Button>
          )}
        </div>
      ))}

      {canManage && (
        <>
          <SectionHeading>{t('members.invites')}</SectionHeading>
          <Button
            disabled={action.busy}
            onClick={() => void action.run(async () => {
              const invite = await api.createInvite(workspaceId, 'member');
              load();
              await navigator.clipboard?.writeText(addressOf(`/invite/${invite.code}`));
              toast(t('members.inviteCopied'));
            })}
          >
            <Icon name="link" size={14} /> {t('members.createInvite')}
          </Button>
          {invites.map((invite) => (
            <div className="flex items-center gap-2" key={invite.id} style={{ padding: '6px 0', borderTop: '1px solid var(--line)' }}>
              <code className="mono font-mono text-label flex-1 min-w-0 truncate">{addressOf(`/invite/${invite.code}`)}</code>
              <Chip>{t(roleKey(invite.role))}</Chip>
              <Button variant="ghost" size="iconSm" title={t('action.copyLink')}
                onClick={() => {
                  void navigator.clipboard?.writeText(addressOf(`/invite/${invite.code}`));
                  toast(t('members.copied'));
                }}
              >
                <Icon name="copy" size={14} />
              </Button>
            </div>
          ))}
        </>
      )}
      {dialog}
    </>
  );
}

/* ------------------------------------------------------------- api + mcp */

/**
 * The calendar feed.
 *
 * Deliberately not created until somebody presses the button. A subscribable
 * URL that exists before anybody wanted one is a URL that can leak before
 * anybody knew it was there — and a person who never opens this screen has no
 * feed to leak.
 */
function CalendarFeed() {
  const t = useT();
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const [url, setUrl] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    api.calendar().then((result) => { setUrl(result.url); setReady(true); }).catch(() => setReady(true));
  }, []);

  const copy = (value: string) => {
    void navigator.clipboard?.writeText(value);
    toast(t('calendar.copied'));
  };

  if (!ready) return null;

  return (
    <>
      {dialog}
      <SectionHeading>{t('calendar.title')}</SectionHeading>
      <p className="text-muted text-body mb-2">{t('calendar.intro')}</p>

      {!url ? (
        <Button onClick={async () => setUrl((await api.calendarOn()).url)}>
          <Icon name="calendar" size={14} /> {t('calendar.create')}
        </Button>
      ) : (
        <>
          <div className="flex items-center gap-2 flex-wrap">
            <Input readOnly value={url} onFocus={(event) => event.currentTarget.select()} className="flex-1 min-w-0 mono font-mono" aria-label={t('calendar.title')} />
            <Button size="sm" onClick={() => copy(url)}>
              <Icon name="copy" size={14} /> {t('action.copy')}
            </Button>
          </div>
          <p className="text-muted text-label mt-2">{t('calendar.paste')}</p>
          <div className="flex items-center gap-2 flex-wrap mt-2">
            <Button size="sm" onClick={() => copy(`${url}?kind=todo`)}>
              <Icon name="list" size={14} /> {t('calendar.asTasks')}
            </Button>
            <Button
              size="sm"
              onClick={async () => {
                if (!(await confirm(t('calendar.rotateWarning'), t('calendar.rotate')))) return;
                setUrl((await api.calendarRotate()).url);
                toast(t('calendar.rotated'));
              }}
            >
              <Icon name="refresh" size={14} /> {t('calendar.rotate')}
            </Button>
            <Button
              size="sm" variant="danger"
              onClick={async () => {
                if (!(await confirm(t('calendar.offWarning'), t('calendar.off')))) return;
                await api.calendarOff();
                setUrl(null);
              }}
            >
              {t('calendar.off')}
            </Button>
          </div>
        </>
      )}
    </>
  );
}

function ApiSettings() {
  useMinute(); // re-reads the ages below once a minute — `design-system/minute.ts`
  const t = useT();
  const { workspaceId, session } = useSession();
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const [tokens, setTokens] = useState<any[]>([]);
  const [name, setName] = useState('Claude');
  const [confined, setConfined] = useState(false);
  const [created, setCreated] = useState<string | null>(null);

  const workspaces = session?.workspaces ?? [];
  /* Der Workspace als Wort, nicht als UUID — und die UUID im `title`, weil sie
     genau dann gebraucht wird, wenn der Name nicht auflösbar ist. */
  const scopeLabel = (id: string | null | undefined) => {
    const scope = tokenScope(id, workspaces);
    if (scope.kind === 'all') return t('api.tokenAllWorkspaces');
    return scope.kind === 'named' ? scope.name : t('api.tokenOtherWorkspace');
  };

  const [failed, setFailed] = useState('');
  const action = useAction();

  const load = () => api.tokens()
    .then((list) => { setTokens(list); setFailed(''); })
    .catch((error) => setFailed(failure(error, t)));
  useEffect(() => {
    load();
  }, []);

  /*
   * What somebody copies out of here has to work when they paste it.
   *
   * This used to be a stdio config pointing at `npx -y @kolibri/mcp`, which is
   * not published — the instruction failed with a 404 for everybody who tried
   * it. The command below needs nothing installed at all: the tools live in
   * this server, and a client that speaks HTTP can simply call it.
   */
  const token = created ?? 'kol_your_token_here';
  const snippet = `claude mcp add --transport http kolibri ${addressOf('/mcp')} \\
  --header "Authorization: Bearer ${token}"`;

  return (
    <>
      <p className="text-muted text-body">{t('api.intro')}</p>
      <GuideHint to="assistant" />

      <SectionHeading>{t('api.tokens')}</SectionHeading>
      <div className="flex items-center gap-2 mb-3">
        <Input placeholder={t('api.tokenName')} value={name} onChange={(event) => setName(event.target.value)} />
        <Button variant="primary" disabled={action.busy}
          onClick={() => void action.run(async () => {
            const token = await api.createToken({ name, workspaceId, confined });
            setCreated(token.token);
            load();
          })}
        >
          <Icon name="plus" size={14} /> {t('action.create')}
        </Button>
      </div>
      {/* Wo das neue Token landet, bevor es angelegt wird: `createToken` bindet
          es an den gerade offenen Workspace, und danach steht das nirgends mehr
          zur Wahl. Das Häkchen entscheidet, ob diese Bindung eine Voreinstellung
          ist oder eine Grenze — zwei verschiedene Dinge, die vorher nur eines
          sein konnten. */}
      <label className={checkRow}>
        <input type="checkbox" checked={confined} onChange={(event) => setConfined(event.target.checked)} />
        <span>{t('api.tokenConfine', { workspace: scopeLabel(workspaceId) })}</span>
      </label>
      <p className="text-muted text-label mb-3">
        {t(confined ? 'api.tokenConfinedTo' : 'api.tokenBoundTo', { workspace: scopeLabel(workspaceId) })}
      </p>

      {tokens.map((token) => (
        <div className="flex items-center gap-2" key={token.id} style={{ padding: '7px 0', borderTop: '1px solid var(--line)' }}>
          <div className="flex-1 min-w-0">
            <div className="truncate">{token.name}</div>
            <div className="text-muted truncate" title={token.workspace_id ?? undefined}>
              <span className="mono font-mono text-label">{token.prefix}… · {token.scopes}</span>
              {' · '}
              {t(token.confined ? 'api.tokenScopeConfined' : 'api.tokenScopeDefault', {
                workspace: scopeLabel(token.workspace_id),
              })}
            </div>
          </div>
          <span className="text-muted text-caption">
            {token.last_used_at ? t('api.usedAgo', { time: relativeTime(token.last_used_at) }) : t('api.neverUsed')}
          </span>
          <Button variant="ghost" size="iconSm" title={t('api.revoke')} disabled={action.busy}
            onClick={async () => {
              if (!(await confirm(t('api.revokeConfirm', { name: token.name }), t('api.revokeAction'), t('api.revoke')))) return;
              void action.run(async () => {
                await api.revokeToken(token.id);
                load();
                toast(t('api.revoked'));
              });
            }}
          >
            <Icon name="trash" size={14} />
          </Button>
        </div>
      ))}
      {failed
        ? <p className="text-label text-danger">{t('common.loadFailed', { reason: failed })}</p>
        : !tokens.length && <span className="text-muted text-label">{t('api.noTokens')}</span>}

      <SectionHeading>{t('api.connect')}</SectionHeading>
      <pre className="md text-label rounded" style={{ background: 'var(--bg-sunken)', border: '1px solid var(--line)', padding: 12, overflowX: 'auto' }}>
        {snippet}
      </pre>
      <div className="flex items-center gap-2 mt-2">
        <Button size="sm" onClick={() => { void navigator.clipboard?.writeText(snippet); toast(t('api.configCopied')); }}>
          <Icon name="copy" size={14} /> {t('api.copyConfig')}
        </Button>
        <span className="text-muted text-label">
          {t('api.orDirect')}
        </span>
      </div>
      {/* Claude on the web has one box for a URL and nowhere to put a token, so
          it signs in instead. Nothing to configure here — the address is the
          whole of it. */}
      <p className="text-muted text-label mt-3">
        {t('api.onTheWeb', { url: publicOrigin() })}
      </p>

      <CalendarFeed />

      {created && (
        <Sheet title={t('api.copyNow')} onClose={() => setCreated(null)}>
          <p className="text-muted">{t('api.copyNowHint')}</p>
          <code className="mono font-mono text-label rounded-sm" style={{ display: 'block', wordBreak: 'break-all', background: 'var(--bg-sunken)', padding: 12 }}>
            {created}
          </code>
          <Button variant="primary" block className="mt-3"
            onClick={() => { void navigator.clipboard?.writeText(created); toast(t('api.tokenCopied')); }}
          >
            <Icon name="copy" size={14} /> {t('api.copyToken')}
          </Button>
        </Sheet>
      )}
      {dialog}
    </>
  );
}

/* ------------------------------------------------------------------ data */

function DataSettings({ onRules }: { onRules: () => void }) {
  const t = useT();
  const runs = useRunsWorkspace();
  const { signOut } = useSession();
  const toast = useToast();
  const [estimate, setEstimate] = useState<{ usage?: number; quota?: number } | null>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);

  useEffect(() => {
    navigator.storage?.estimate?.().then(setEstimate).catch(() => undefined);
    navigator.storage?.persisted?.().then(setPersisted).catch(() => undefined);
  }, []);

  const mb = (value?: number) => (value ? `${(value / 1024 / 1024).toLocaleString(currentLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB` : '—');

  return (
    <>
      {/* First, because it is what people come here for and the More screen links straight to it. */}
      <Trash />

      <div className="my-2 h-px bg-line" style={{ margin: '22px 0' }} />

      {/* An administrator's to read; everybody else got an error where the list should be. */}
      {runs && <AuditLog />}
      {runs && <div className="my-2 h-px bg-line" style={{ margin: '22px 0' }} />}

      {/* Where they stood until the rules that use them had a screen: somebody
          following an old link or an old habit is told where they are now. */}
      <p id="webhooks" className="m-0 text-body text-muted">
        <Link className="text-accent underline underline-offset-2" to="/settings?tab=automation#webhooks" onClick={onRules}>
          {t('hooks.moved', { place: t('settings.tabAutomation') })}
        </Link>
      </p>

      <div className="my-2 h-px bg-line" style={{ margin: '22px 0' }} />

      <SectionHeading tight>{t('data.offlineCopy')}</SectionHeading>
      <p className="text-muted text-body">{t('data.offlineIntro')}</p>
      <GuideHint to="sync" />
      <div className="rounded border border-line bg-raised p-3.5 mb-3.5">
        <div className="flex items-center gap-2"><span className="flex-1 min-w-0">{t('data.localData')}</span><strong>{mb(estimate?.usage)}</strong></div>
        <div className="flex items-center gap-2"><span className="flex-1 min-w-0">{t('data.available')}</span><strong>{mb(estimate?.quota)}</strong></div>
        <div className="flex items-center gap-2">
          <span className="flex-1 min-w-0">{t('data.persisted')}</span>
          <strong>{persisted === null ? '—' : persisted ? t('data.persistedYes') : t('data.persistedBestEffort')}</strong>
        </div>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <Button
          onClick={async () => {
            const registration = await navigator.serviceWorker?.getRegistration();
            await registration?.update();
            toast(t('data.updateChecked'));
          }}
        >
          <Icon name="refresh" size={14} /> {t('data.checkUpdate')}
        </Button>
        <Button variant="danger"
          onClick={async () => {
            if (await signOut()) toast(t('data.cleared'));
          }}
        >
          <Icon name="logout" size={14} /> {t('data.signOutClear')}
        </Button>
      </div>

      {!estimate && <Empty icon="server" title={t('data.storageUnavailable')} hint={t('data.storageUnavailableHint')} />}

      <div className="my-2 h-px bg-line" style={{ margin: '22px 0' }} />

      <WorkspaceTransfer />

      <div className="my-2 h-px bg-line" style={{ margin: '22px 0' }} />

      <PersonalExport />

      {/* Renders nothing at all unless this account administers the instance —
          the panel asks the server rather than guessing from a role held in
          one workspace. */}
      <Backups />
    </>
  );
}
