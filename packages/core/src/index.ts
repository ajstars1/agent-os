export { AgentEngine } from './engine.js';
export type { EngineInput } from './engine.js';
export { ClaudeClient } from './llm/claude.js';
export {
  claudeOAuthHeaders,
  getClaudeCodeVersion,
  hasClaudeAuthSync,
  isClaudeOAuthToken,
  readClaudeCodeCredentials,
  resolveClaudeAuth,
} from './llm/claude-code-auth.js';
export type { ClaudeAuth } from './llm/claude-code-auth.js';
export { GeminiClient } from './llm/gemini.js';
export type { GeminiMessage } from './llm/gemini.js';
export { LLMRouter } from './llm/router.js';
export type { IClassifier, RoutedProvider, ParsedModel } from './llm/router.js';
export { OpenRouterClient, resolveORModel, OR_DEFAULT_MODEL } from './llm/openrouter.js';
export { OllamaClient, checkOllamaAvailable, OLLAMA_DEFAULT_MODEL } from './llm/ollama.js';
export type { IMemoryStore } from './memory/interface.js';
export { SQLiteMemoryStore } from './memory/sqlite.js';
export { TieredStore } from './memory/tiered-store.js';
export type { KnowledgeChunk, L0Entry } from './memory/tiered-store.js';
export { StateRouter } from './memory/state-router.js';
export type { ConversationState, RetrievalDepth } from './memory/state-router.js';
export { HAMRetriever } from './memory/retriever.js';
export type { RetrievalResult } from './memory/retriever.js';
export { HAMCompressor } from './memory/compressor.js';
export { ingestSkillsToHAM } from './memory/ham-skill-ingester.js';
export { EpisodicStore } from './memory/episodic-store.js';
export type { Episode, EpisodeTone } from './memory/episodic-store.js';
export { UserProfileStore } from './memory/user-profile-store.js';
export type { UserProfile, UserProject, PartialUserProfile } from './memory/user-profile-store.js';
export { ProfileExtractor } from './memory/profile-extractor.js';
export { buildContext } from './memory/context-builder.js';
export type { ContextInput, BuiltContext } from './memory/context-builder.js';
export { SkillLoader } from './skills/loader.js';
export { SkillRecommender } from './skills/recommender.js';
export type { SkillSuggestion } from './skills/recommender.js';
export { ToolRegistry } from './tools/registry.js';
export { MCPClient } from './tools/mcp-client.js';
export type { MCPServerConfig } from './tools/mcp-client.js';
export { registerBuiltinTools, setPermissionCallback } from './tools/builtin.js';
export { AgentLoader } from './agents/loader.js';
export type { AgentProfile } from './agents/types.js';
export { TaskQueue } from './agents/task-queue.js';
export type { Task, TaskType, TaskStatus } from './agents/task-queue.js';
export { WorkerAgent } from './agents/worker.js';
export type { WorkerConfig, WorkerResult } from './agents/worker.js';
export { Orchestrator } from './agents/orchestrator.js';
export type { OrchestratorEvent, RequestComplexity, SubTask } from './agents/orchestrator.js';
export { ResearchAgent } from './agents/specialists/research.js';
export { CodeAgent } from './agents/specialists/code.js';
export { PlannerAgent } from './agents/specialists/planner.js';
export { LearnerClient } from './memory/learner-client.js';
export type { Prediction, HotTopic, LearnerWarmup } from './memory/learner-client.js';
export { FeedbackStore } from './memory/feedback-store.js';
export type { FeedbackEntry } from './memory/feedback-store.js';
export { runCurator, shouldRunCurator, recordSkillUsage } from './skills/curator.js';
export type { CuratorResult, CuratorOptions, SkillMeta } from './skills/curator.js';
export { searchSessions, searchAndSummarise, ensureFts5Schema } from './memory/fts5.js';
export type { FtsMatch, SummarisedSearchResult, SessionSearchOptions } from './memory/fts5.js';
export { readUserModel, getUserModelBlock, addUserFact, removeUserFact, extractAndUpdateUserModel, handleUserModelTool } from './memory/user-model.js';
export { compressHistory, getContextLimit } from './memory/context-compressor.js';
export type { CompressionResult } from './memory/context-compressor.js';

import type { Config } from '@agent-os-core/shared';
import { FeedbackStore as _FeedbackStore } from './memory/feedback-store.js';
import { ClaudeClient } from './llm/claude.js';
import { resolveClaudeAuth } from './llm/claude-code-auth.js';
import { GeminiClient } from './llm/gemini.js';
import { LLMRouter } from './llm/router.js';
import { SQLiteMemoryStore } from './memory/sqlite.js';
import { TieredStore } from './memory/tiered-store.js';
import { HAMRetriever } from './memory/retriever.js';
import { HAMCompressor } from './memory/compressor.js';
import { ingestSkillsToHAM } from './memory/ham-skill-ingester.js';
import { EpisodicStore } from './memory/episodic-store.js';
import { UserProfileStore } from './memory/user-profile-store.js';
import { ProfileExtractor } from './memory/profile-extractor.js';
import { SkillLoader } from './skills/loader.js';
import { ToolRegistry } from './tools/registry.js';
import { AgentEngine } from './engine.js';
import { AgentLoader } from './agents/loader.js';
import { registerBuiltinTools } from './tools/builtin.js';
import { registerTaskTools } from './tools/tasktools.js';
import { createLogger } from '@agent-os-core/shared';
import { NeuralClient } from './memory/neural-client.js';
import { LearnerClient } from './memory/learner-client.js';
import { join, dirname } from 'node:path';

/** Derive episodic/profile DB path alongside the main DB. */
function companionDbPath(mainDbPath: string): string {
  const dir = dirname(mainDbPath);
  return join(dir, 'companion.db');
}

export interface BootstrapResult {
  engine: AgentEngine;
  memory: SQLiteMemoryStore;
  skills: SkillLoader;
  tools: ToolRegistry;
  agents: AgentLoader;
  hamStore: TieredStore;
  hamCompressor: HAMCompressor | null;
  episodicStore: EpisodicStore;
  userProfileStore: UserProfileStore;
  learnerClient: LearnerClient;
  feedbackStore: _FeedbackStore;
}

export async function bootstrap(config: Config): Promise<BootstrapResult> {
  const logger = createLogger('agent-os', config.LOG_LEVEL);

  const memory = new SQLiteMemoryStore(config.DB_PATH);

  const skills = new SkillLoader(config.SKILLS_DIR, config.CLAUDE_MD_PATH, logger);
  await skills.load();
  skills.startWatching();

  const tools = new ToolRegistry(logger);

  const allowedDirs = config.ALLOWED_DIRS
    ? config.ALLOWED_DIRS.split(':').filter(Boolean)
    : [];

  // ── HAM memory layer ──────────────────────────────────────────────────────
  const hamStore = new TieredStore(config.DB_PATH);
  const neuralClient = new NeuralClient(config.NEURAL_ENGINE_URL);
  const hamRetriever = new HAMRetriever(hamStore, neuralClient);
  const hamCompressor = config.GOOGLE_API_KEY
    ? new HAMCompressor(config.GOOGLE_API_KEY, hamStore)
    : null;

  registerBuiltinTools(tools, logger, allowedDirs, hamStore, hamCompressor ?? undefined);

  try {
    await tools.loadFromMCPConfig('./.mcp.json');
  } catch (err: unknown) {
    logger.warn({ err }, 'Failed to load MCP config');
  }

  const claudeAuth = await resolveClaudeAuth(config.ANTHROPIC_API_KEY);
  const claude = claudeAuth ? new ClaudeClient(claudeAuth) : null;
  const gemini = config.GOOGLE_API_KEY ? new GeminiClient(config.GOOGLE_API_KEY) : null;
  const router = new LLMRouter(gemini, config.DEFAULT_MODEL);

  const { OpenRouterClient } = await import('./llm/openrouter.js');
  const { OllamaClient } = await import('./llm/ollama.js');
  const openrouter = config.OPENROUTER_API_KEY ? new OpenRouterClient(config.OPENROUTER_API_KEY) : null;
  const ollama = new OllamaClient(); // always instantiated; fails gracefully if not running

  const agents = new AgentLoader(config.AGENTS_DIR, logger);
  await agents.load();

  // ── Companion memory layer ────────────────────────────────────────────────
  const compDbPath = companionDbPath(config.DB_PATH);
  const episodicStore = new EpisodicStore(compDbPath);
  const userProfileStore = new UserProfileStore(compDbPath);

  // ── Background learner warmup ─────────────────────────────────────────────
  // Reads predictions/hot-topics written by the Python bg_learner daemon.
  // If the learner hasn't run yet (first boot), returns empty — no crash.
  const learnerClient = new LearnerClient(compDbPath);
  const learnerWarmup = learnerClient.warmup();
  const learnerTopics = learnerClient.getContextTopics(learnerWarmup);
  if (learnerWarmup.hasData) {
    logger.info(
      { predictions: learnerWarmup.predictions.length, hotTopics: learnerWarmup.hotTopics.length },
      'Learner warmup complete',
    );
  }

  // Increment session count each bootstrap (= each CLI/Discord session)
  userProfileStore.recordSession();

  const profileExtractor = config.GOOGLE_API_KEY
    ? new ProfileExtractor(config.GOOGLE_API_KEY, userProfileStore, episodicStore)
    : undefined;

  // Auto-ingest skills into HAM (only if Gemini available for compression)
  if (hamCompressor) {
    ingestSkillsToHAM(config.SKILLS_DIR, hamStore, hamCompressor, logger).catch((err: unknown) => {
      logger.warn({ err }, 'HAM skill ingestion failed');
    });
  }

  const feedbackStore = new _FeedbackStore(config.DB_PATH.replace('.db', '-feedback.db'));

  const engine = new AgentEngine(
    config, memory, skills, tools, claude, gemini, router, openrouter, ollama, logger,
    hamRetriever, hamStore, hamCompressor,
    undefined,              // semanticGraph (uses default)
    episodicStore,
    userProfileStore,
    profileExtractor,
    learnerTopics,          // pre-loaded hot topics from bg learner
    feedbackStore,
  );

  registerTaskTools(tools, engine.planningManager, engine.taskRegistry, logger);

  return { engine, memory, skills, tools, agents, hamStore, hamCompressor, episodicStore, userProfileStore, learnerClient, feedbackStore };
}
