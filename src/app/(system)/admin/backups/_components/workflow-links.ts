// The GitHub workflows the Backups pages link to. The app starts neither
// (N68 option C): a system admin runs them in GitHub.

const ACTIONS = 'https://github.com/extrapreneur/sports-event-manager/actions/workflows'

export const PREVIEW_WORKFLOW = `${ACTIONS}/restore-tenant-diff.yml`
export const RESTORE_WORKFLOW = `${ACTIONS}/restore-tenant.yml`
