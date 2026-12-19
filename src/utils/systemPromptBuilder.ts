
import * as vscode from 'vscode';
import { Logger } from '../logger';
import { PromptTemplates } from '../promptTemplates';
import { DiscussionCapabilities, getAvailableShells, getEnvironmentAwarenessBlock, sanitizeDisabledProtocolMentions } from '../utils';
import { MemoryManager } from '../memoryManager';

// Angle-bracket helpers so the prompt templates can contain literal XML-ish
// example tags (<file>, 