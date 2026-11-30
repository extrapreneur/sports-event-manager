import { notFound } from 'next/navigation'
import { requireSystemAdmin } from '@/lib/auth/tenant'
import { getServerTranslation } from '@/lib/i18n/server'
import { getUserLanguage } from '@/lib/i18n/user-language'
import { StatusCard } from './_components/status-card'
import {
  fetchSupabaseStatus,
  fetchTwilioStatus,
  fetchSentryStatus,
  fetchGitHubActionsStatus,
  fetchAzureStatus,
  FAILED_CONCLUSIONS,
  AZURE_RUNNING_STATUS_OK,
} from './_lib/fetch-status'
import { relativeTime } from './_lib/relative-time'
import {
  currentSupabaseProjectRef,
  AZURE_DEV_RESOURCE_GROUP,
  AZURE_PROD_RESOURCE_GROUP,
  azurePortalResourceGroupUrl,
  supabaseBackupsUrl,
  SUPABASE_PLAN,
  SUPABASE_BACKUP_RETENTION_DAYS,
} from './_lib/constants'

export default async function SystemHealthPage() {
  const auth = await requireSystemAdmin()
  if ('error' in auth) notFound()

  const language = await getUserLanguage()
  const t = await getServerTranslation(language, 'admin')
  const statusLabels = {
    ok: t('health.status.ok'),
    error: t('health.status.error'),
    unknown: t('health.status.unknown'),
  }

  const [supabase, twilio, sentry, githubActions, azure] = await Promise.all([
    fetchSupabaseStatus(),
    fetchTwilioStatus(),
    fetchSentryStatus(),
    fetchGitHubActionsStatus(),
    fetchAzureStatus(),
  ])
  const supabaseProjectRef = currentSupabaseProjectRef()
  const isLocalSupabase = supabaseProjectRef === 'local (Docker)'
  // process.env.SENTRY_PROJECT, not a value from fetchSentryStatus — the
  // point is to name which project the count below is even for, so it must
  // come from the same place fetchSentryStatus reads it from, independent of
  // whether the probe succeeded.
  const sentryProjectName = process.env.SENTRY_PROJECT

  return (
    <div className="mx-auto max-w-[1240px] px-4 pb-16 pt-8 md:px-10">
      <h1 className="page-title mb-2">{t('health.title')}</h1>
      <p className="mb-6 max-w-[62ch] text-sm leading-relaxed text-ink-label">
        {t('health.subtitle')}
      </p>

      {/* One column, not the 2-up grid this had before: each card is a
          label/value list whose values (a project ref, a phone number) are
          long enough that two narrow columns wrapped them. */}
      <div className="flex max-w-3xl flex-col gap-4">
        <StatusCard
          title={t('health.supabase.title')}
          status={supabase.status}
          statusLabels={statusLabels}
          facts={[
            { label: t('health.supabase.project'), value: supabaseProjectRef },
            {
              label: t('health.supabase.postgrestQuery'),
              value:
                supabase.status === 'ok' ? t('health.supabase.ok') : t('health.supabase.error'),
            },
          ]}
          note={t('health.supabase.note')}
          links={
            isLocalSupabase
              ? [
                  {
                    label: t('health.supabase.allProjects'),
                    href: 'https://supabase.com/dashboard/projects',
                  },
                ]
              : [
                  {
                    label: t('health.supabase.openInDashboard'),
                    href: `https://supabase.com/dashboard/project/${supabaseProjectRef}`,
                  },
                  {
                    label: t('health.supabase.allProjects'),
                    href: 'https://supabase.com/dashboard/projects',
                  },
                ]
          }
        />

        {/* Backups (N9). Deliberately 'unknown' rather than 'ok': this app has
            no credential that can ask Supabase whether last night's backup
            actually ran, and a green tick asserted from a constant would be a
            claim nobody verified — the worst possible thing for a card an
            operator consults during an incident. It states what the plan
            provides and links to where the real list lives.

            Hidden on a local stack, which has no scheduled backups at all. */}
        {!isLocalSupabase && (
          <StatusCard
            title={t('health.backups.title')}
            status="unknown"
            statusLabels={statusLabels}
            facts={[
              { label: t('health.backups.frequency'), value: t('health.backups.daily') },
              {
                label: t('health.backups.retention'),
                value: t('health.backups.days', { count: SUPABASE_BACKUP_RETENTION_DAYS }),
              },
              { label: t('health.backups.plan'), value: SUPABASE_PLAN },
            ]}
            note={t('health.backups.note')}
            links={[
              {
                label: t('health.backups.viewBackups'),
                href: supabaseBackupsUrl(supabaseProjectRef),
              },
            ]}
          />
        )}

        <StatusCard
          title={t('health.twilio.title')}
          status={twilio.status}
          statusLabels={statusLabels}
          facts={
            twilio.status === 'ok'
              ? [
                  { label: t('health.twilio.fromNumber'), value: twilio.fromNumber ?? '—' },
                  {
                    label: t('health.twilio.sentToday'),
                    value: String(twilio.sentToday ?? 0),
                  },
                ]
              : undefined
          }
          note={
            twilio.status === 'ok'
              ? t('health.twilio.noteOk')
              : twilio.status === 'unknown'
                ? t('health.twilio.noteUnknown')
                : undefined
          }
          links={[{ label: t('health.twilio.console'), href: 'https://console.twilio.com/' }]}
        />

        <StatusCard
          title={t('health.sentry.title')}
          status={sentry.status}
          statusLabels={statusLabels}
          facts={
            sentry.status === 'ok'
              ? [
                  { label: t('health.sentry.project'), value: sentryProjectName ?? '—' },
                  {
                    label: t('health.sentry.unresolved24h'),
                    value: String(sentry.unresolvedCount ?? 0),
                  },
                ]
              : undefined
          }
          note={
            sentry.status === 'unknown' ? t('health.sentry.noteUnknown') : t('health.sentry.noteOk')
          }
          links={[
            {
              label: sentryProjectName
                ? t('health.sentry.unresolvedIn', { project: sentryProjectName })
                : t('health.sentry.openUnresolved'),
              // Project-scoped URL (slug-based), same base as the two
              // overview links below — verified 2026-09-02 to resolve
              // (200). The newer org-wide /issues/ stream filters by numeric
              // project id, not slug, and that id isn't available from any
              // env var this app has, so it isn't used here.
              href: `https://extrapreneur.sentry.io/projects/${sentryProjectName ?? 'viadal-event-dev'}/?query=is%3Aunresolved&statsPeriod=24h`,
            },
            {
              label: t('health.sentry.devProjectOverview'),
              href: 'https://extrapreneur.sentry.io/projects/viadal-event-dev/',
            },
            {
              label: t('health.sentry.prodProjectOverview'),
              href: 'https://extrapreneur.sentry.io/projects/viadal-event-prod/',
            },
          ]}
        />

        <StatusCard
          title={t('health.azure.title')}
          status={azure.status}
          statusLabels={statusLabels}
          facts={azure.environments?.map((env) => ({
            label: t(env.environment === 'prod' ? 'health.azure.prod' : 'health.azure.dev'),
            value: `${env.runningStatus} · ${env.revision}`,
            href: env.url,
            tone:
              env.runningStatus === AZURE_RUNNING_STATUS_OK
                ? ('default' as const)
                : ('error' as const),
          }))}
          note={azure.status === 'unknown' ? t('health.azure.noteUnknown') : t('health.azure.note')}
          links={[
            {
              label: t('health.azure.devPortal'),
              href: azurePortalResourceGroupUrl(AZURE_DEV_RESOURCE_GROUP),
            },
            {
              label: t('health.azure.prodPortal'),
              href: azurePortalResourceGroupUrl(AZURE_PROD_RESOURCE_GROUP),
            },
          ]}
        />

        <StatusCard
          title={t('health.githubActions.title')}
          status={githubActions.status}
          statusLabels={statusLabels}
          facts={githubActions.runs?.map((run) => {
            const when = relativeTime(run.startedAt, language)
            const conclusion = t(`health.githubActions.conclusion.${run.conclusion}`)
            return {
              label: t(
                run.workflow === 'deploy-prod.yml'
                  ? 'health.githubActions.prod'
                  : 'health.githubActions.dev'
              ),
              value: when ? `${conclusion} · ${when}` : conclusion,
              href: run.url,
              tone: FAILED_CONCLUSIONS.has(run.conclusion)
                ? ('error' as const)
                : ('default' as const),
            }
          })}
          note={
            githubActions.status === 'unknown'
              ? t('health.githubActions.noteUnknown')
              : t('health.githubActions.note')
          }
          links={[
            {
              label: t('health.githubActions.deployRuns'),
              href: 'https://github.com/extrapreneur/sports-event-manager/actions',
            },
          ]}
        />
      </div>
    </div>
  )
}
