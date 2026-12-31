// The messages of coding agents and of the command-line tool. These files are public.
export * from './errors.js';
export * from './handovers.js';
export { agentSchema, audienceSchema, pairingResultSchema, pairingStartedSchema, projectListSchema, type Agent, type PairingStarted, type Project } from './connecting.js';
export * from './intents.js';
export * from './knowledge.js';
export { findSecret } from './secrets.js';
export * from './reading.js';
export * from './requests.js';
export * from './tools.js';
export * from './versions.js';
