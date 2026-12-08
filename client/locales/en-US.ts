import fileUi from '../extensions/nocobase-file-component-ui/locales/en-US.js';
import { inventoryEnUS } from '../pages/inventory/locale.js';
import hostAgentsEnUS from './host-agents-en-US.js';
import agentChecksEnUS from './agent-checks-en-US.js';
import agentTelemetryEnUS from './agent-telemetry-en-US.js';
import reminderEnUS from '../pages/settings/inventory-reminders/en-US.js';
import type { LocaleResource } from '@nocobase/i18n';

import systemEnUS from './system/en-US.js';

const enUS = {
  // The template's own copy: the shell, the sign-in pages, shared components and the homepage. Keep it in
  // `./system/` so a template upgrade can replace it without touching the application's copy below.
  ...systemEnUS,
  ...fileUi,
  // The application's copy goes here, one group per feature. A shared group such as `navigation` is extended by
  // spreading the system one first, `navigation: { ...systemEnUS.navigation, orders: 'Orders' }`, since a group
  // written here replaces the system group of the same name rather than merging with it.
  'navigation.brandHome': 'T-One home',
  'navigation.softwareVersion': 'v{{version}}',
  'auth.brandTitle': 'Server inventory and maintenance',
  'auth.brandDescription':
    'View servers, deployments, and linked domains in one place, and record renewals and maintenance.',
  app: { ...systemEnUS.app, title: 'T-One' },
  dataTable: {
    ...systemEnUS.dataTable,
    recordCount: 'Records: {{count}}',
    moveColumnUp: 'Move {{column}} up',
    moveColumnDown: 'Move {{column}} down',
    clearSort: 'Clear sorting',
    resetColumns: 'Restore default columns',
  },
  datePicker: { ...systemEnUS.datePicker, backToToday: 'Back to today' },
  settings: {
    ...systemEnUS.settings,
    title: 'Application settings',
    platform: 'Platform settings',
  },
  sidebarFooter: {
    projectLink: 'Open project website',
  },
  dataBackup: {
    title: 'Data backup',
    description:
      'Export or import inventory data and expiry reminder rules as a JSON file.',
    included:
      'Includes the five ledgers and their links, provider logos, maintenance history, per-record reminder switches, and saved reminder rules, time zone, and channel choices.',
    excluded:
      'Does not include accounts, roles, assignees, additional recipients, channel credentials, delivery history, or application secrets.',
    fullBackup:
      'For a full instance backup, run this command from the application directory on the server:',
    export: {
      title: 'Export basic data',
      description:
        'Download the current inventory and saved reminder rules as a portable JSON file.',
      action: 'Export basic data',
      pending: 'Preparing download…',
      started: 'The JSON download has started.',
      limit:
        'The inventory exceeds the portable export limit. Use a full instance backup instead.',
      failed:
        'Could not download the backup. Check your connection and try again.',
    },
    import: {
      title: 'Import basic data',
      description:
        'Import never overwrites records or reminder rules. Imported rules start disabled. Invalid data or a conflict cancels the entire import.',
      file: 'Backup file',
      hint: 'Choose a JSON file exported by T-One, up to {{maxMiB}} MiB.',
      action: 'Import data',
      pending: 'Importing…',
      success_one: 'Imported {{count}} record.',
      success_other: 'Imported {{count}} records.',
      empty: 'This backup contained no records to import.',
      reminderImported:
        'Expiry reminder rules were imported with sending disabled. Check assignees, recipients and channels before enabling them.',
      tooLarge:
        'The file exceeds the {{maxMiB}} MiB limit. Choose a smaller T-One export.',
      limit:
        'The backup exceeds the portable import limits. Choose a smaller T-One export.',
      invalid:
        'This file is not a supported T-One backup. Use an unmodified JSON export.',
      invalidRecord:
        'Some record fields are invalid. Export the data again from a compatible T-One instance.',
      unreadable:
        'Could not read the file. Check that it is stored on this device and select it again.',
      references:
        'A record in the backup links to a missing record. Export the complete inventory again, then import that file.',
      conflict:
        'A record in the backup conflicts with existing data. Check for duplicate records or import into an empty instance.',
      reminderConflict:
        'The target already has saved expiry reminder rules. Nothing was imported.',
      remindersActive:
        'Disable expiry reminder sending in the target before importing records with reminders on. Nothing was imported.',
      restore:
        'A previous import was not confirmed. Select the same file to check its result safely.',
      uncertain:
        'The import result could not be confirmed. Retry with the same file to check the result without importing twice.',
      expired:
        'The retry period has ended. Check whether the records were imported before trying again.',
      failed:
        'Could not import the backup. Check your connection and try again.',
    },
  },
  inventory: inventoryEnUS,
  hostAgents: hostAgentsEnUS,
  agentChecks: agentChecksEnUS,
  agentTelemetry: agentTelemetryEnUS,
  inventoryReminders: reminderEnUS,
  home: {
    title: 'T-One Dashboard',
    tagline: 'See your servers in one place. Stay ahead of maintenance.',
    hideIntro: 'Hide dashboard introduction',
    showIntro: 'Show dashboard introduction',
    monitoring: {
      title: 'Monitoring at a glance',
      hosts: 'Servers',
      pickCheck: 'Check',
      latestValue: 'Latest report',
      latestCheck: 'Last result received',
      openCheck: 'Open check details',
      chartHint: 'Last 24 hours. Lines show averages; gaps mean no measurements.',
      range: 'Last 24 hours',
    },
    renewals: {
      title: 'Renewal overview',
      records: 'Renewal queue',
      status: { expired: 'Overdue', today: 'Due today', upcoming: 'Due within 30 days' },
      empty: 'No renewals are due in this window.',
      failed: 'Some renewal figures could not be loaded.',
    },
  },
  appearance: {
    ...systemEnUS.appearance,
    themes: {
      ...systemEnUS.appearance.themes,
      ledger: 'Ledger Index',
      blueprint: 'Blueprint Nodes',
      archive: 'Archive Stamp',
      steel: 'Steel Blue',
    },
  },
  profile: {
    title: 'Profile',
    description: 'Manage the name and avatar shown in this application.',
    name: 'Display name',
    nameRequired: 'Enter a display name.',
    avatar: 'Avatar',
    avatarHint: 'Choose a JPEG, PNG or WebP image up to 10 MB.',
    changeAvatar: 'Upload avatar',
    removeAvatar: 'Remove avatar',
    cropTitle: 'Crop avatar',
    cropHint:
      'Drag or use the arrow keys to position the image. Adjust the zoom below.',
    cropArea: 'Image position',
    zoom: 'Zoom',
    saveAvatar: 'Save avatar',
    avatarSaved: 'Avatar updated.',
    invalidImage: 'Choose a readable JPEG, PNG or WebP image up to 10 MB.',
    avatarFailed: 'Could not save your avatar. Try again.',
    saved: 'Profile saved.',
    failed: 'Could not save your profile. Try again.',
  },
  accountInvitations: {
    title: 'User invitations',
    description:
      'Invite a person to this application. Assign roles from Users after they join.',
    email: 'Email address',
    submit: 'Invite user',
    existingUser:
      'This email already belongs to a user. No invitation was sent.',
    emailSent: 'Invitation email sent. You can also share the link privately.',
    linkOnly: 'Email was not sent. Share this invitation link privately.',
    unavailable:
      'No shareable link was returned. Check the invitation or try again.',
    link: 'Invitation link',
    copy: 'Copy link',
    copied: 'Invitation link copied.',
    copyFailed: 'Could not copy the link. Select and copy it manually.',
    failed: 'Could not create an invitation. Check the address and try again.',
  },
  serviceProviders: {
    title: 'Service providers',
    description:
      'Find and maintain the service providers in your shared inventory.',
    new: 'New provider',
    detail: 'Provider details',
    edit: 'Edit provider',
    search: 'Search providers',
    empty: 'No service providers yet.',
    emptyValue: '—',
    rowActions: 'Actions',
    rowActionsFor: 'More actions for {{name}}',
    fields: {
      name: 'Name',
      website: 'Website',
      notes: 'Notes',
      websiteHint:
        'Enter the public website, starting with https:// or http://.',
      notesHint: 'Do not include passwords, API keys, or other credentials.',
    },
    errors: {
      nameRequired: 'Enter a provider name.',
      nameTooLong: 'Use 120 characters or fewer for the name.',
      nameTaken: 'A service provider with this name already exists.',
      websiteInvalid: 'Enter a valid HTTP or HTTPS URL without credentials.',
      websiteTooLong: 'Use 500 characters or fewer for the website.',
      notesTooLong: 'Use 2,000 characters or fewer for notes.',
      searchTooLong: 'Use 120 characters or fewer for the search.',
      permissionCheck: 'Could not check access to service providers.',
      forbidden: 'You do not have permission to perform this operation.',
      notFound:
        'This service provider no longer exists or is outside your access.',
      loadFailed: 'Could not load the service provider. Try again.',
      uncertain:
        'The save may have succeeded. Retry without changing the original values to confirm the outcome.',
      restoreInput:
        'A previous save was not confirmed. Re-enter the original values and save again to check the outcome.',
      originalInputRequired:
        'Enter exactly the values you submitted before and try again.',
      operationExpired:
        'The previous save can no longer be retried. Check the directory to confirm whether it was saved.',
    },
    saved: '{{name}} saved.',
    actions: {
      view: {
        title: 'View',
        description:
          'Search and view service providers within the selected record scope.',
      },
      create: {
        title: 'Create',
        description: 'Add a service provider to the shared directory.',
      },
      edit: {
        title: 'Edit',
        description:
          'Change the name, website, and notes of service providers within the selected record scope.',
      },
    },
    roles: {
      reader: 'Service provider reader',
      maintainer: 'Service provider maintainer',
    },
  },
};

/**
 * The shape every locale of this application follows, derived from the English wording above.
 *
 * Anything a plugin does not translate falls back to this namespace, so a term defined here is reused everywhere
 * without each plugin repeating it.
 */
export type AppResource = LocaleResource<typeof enUS>;

export default enUS;
