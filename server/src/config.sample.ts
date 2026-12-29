// Sample display-name config (tracked in git).
// Copy this file to server/src/config.ts, replace the USER_NAME and
// CHARACTER_NAME placeholders with the names to show, and keep client/src/config.ts
// in sync (same values). config.ts itself is gitignored, so a real
// name written there is never committed; never put a real name in
// this sample file. SPACE_SLUG is this space's slug in your Muse
// environment (space.json "slug"); it is used only to tell the agent
// which space to save the task-status snapshot back to.
export const USER_NAME = "{{userName}}";
export const CHARACTER_NAME = "{{characterName}}";
export const SPACE_SLUG = "{{spaceSlug}}";
