import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';

export default definePluginEntry({
  id: 'minimax-si',
  name: 'Minimax SI API',
  description: 'Distributes the Minimax SI API skill with safe read-only defaults and explicit write approval.',
  register() {},
});
