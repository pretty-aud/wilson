// =============================================================================
// _shared/slackManifest.ts: the Slack app's manifest, as a file.
//
// An admin creates the company's own Slack app from it (Slack, Create an app,
// From an app manifest), one app per company, so no token or signing secret
// is ever shared between companies (PLAN_PART_5 3.5). slack-settings hands it
// to the Admin terminal's card with this environment's events address filled
// in, and with Slack's "create from manifest" link, which carries the manifest
// only: no secret, no personal data.
//
// The name is "WILSON" (the owner's ruling). The permissions are the fewest
// that work (PLAN_PART_3 section 4, PLAN_PART_5 3.5): no files:read (files
// from Slack are not read in this version), no files:write, no
// chat:write.public (WILSON speaks only where it was invited). Adding one later
// needs the app reinstalled in Slack; the token stays the same.
// =============================================================================

export const SLACK_APP_NAME = 'WILSON'

export const SLACK_BOT_SCOPES = [
  'app_mentions:read',
  'channels:history',
  'channels:read',
  'chat:write',
  'groups:history',
  'groups:read',
  'im:history',
  'reactions:write',
  'users:read',
  'users:read.email',
] as const

export const SLACK_BOT_EVENTS = [
  'app_mention',
  'app_uninstalled',
  'member_joined_channel',
  'message.im',
] as const

/** The manifest, with the address Slack must send events to. */
export function slackManifest(eventsUrl: string): Record<string, unknown> {
  return {
    display_information: {
      name: SLACK_APP_NAME,
      description: 'WILSON, your production assistant, in Slack.',
    },
    features: {
      app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      bot_user: { display_name: SLACK_APP_NAME, always_online: true },
    },
    oauth_config: { scopes: { bot: [...SLACK_BOT_SCOPES] } },
    settings: {
      event_subscriptions: { request_url: eventsUrl, bot_events: [...SLACK_BOT_EVENTS] },
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      token_rotation_enabled: false,
    },
  }
}

/** Slack's "create an app from this manifest" link (not yet proven against Slack: her hand walk proves it). */
export function slackManifestUrl(manifest: Record<string, unknown>): string {
  return 'https://api.slack.com/apps?new_app=1&manifest_json=' + encodeURIComponent(JSON.stringify(manifest))
}
