import { ToolDefinition } from '../tool';
import { addFilesToContextTool } from './addFilesToContext';
import { autoSelectContextFilesTool } from './autoSelectContextFiles';
import { manageSelectionsTool } from './manageSelections';
import { createPythonEnvironmentTool } from './createPythonEnvironment';
import { removeFilesFromContextTool } from './removeFilesFromContext';
import { editPlanTool } from './editPlan';
import { executeCommandTool } from './executeCommand';
import { executePythonScriptTool } from './executePythonScript';
import { generateCodeTool } from './generateCode';
import { generateImageTool } from './generateImage';
import { getEnvironmentDetailsTool } from './getEnvironmentDetails';
import { installPythonDependenciesTool } from './installPythonDependencies';
import { listFilesTool } from './listFiles';
import { deleteFileTool } from './deleteFile';
import { readCodeGraphTool } from './readCodeGraph';
import { updateCodeGraphTool } from './updateCodeGraph';
import { queryArchitectureTool } from './queryArchitecture';
import { readExternalFileTool } from './readExternalFile';
import { readFileTool } from './readFile';
import { readFilesTool } from './readFiles';
import { requestUserInputTool } from './requestUserInput';
import { rlmReplTool } from './rlmRepl';
import { runFileTool } from './runFile';
import { runTestsTool } from './runTests';
import { scrapeWebsiteTool } from './scrapeWebsite';
import { searchArxivTool } from './searchArxiv';
import { grepSearchTool } from './searchFiles';
import { findFilesByNameTool } from './findFilesByName';
import { searchWebTool } from './searchWeb';
import { navigateToCodeTool } from './navigateToCode';
import { setLaunchEntrypointTool } from './setLaunchEntrypoint';
import { setVscodePythonInterpreterTool } from './setVscodePythonInterpreter';
import { submitResponseTool } from './submitResponse';
import { buildSkillTool } from './buildSkill';
import { manageSkillsTool } from './manageSkills';
import { prepareEnvironmentTool } from './prepareEnvironment';
import { researchWebPageTool } from './researchWebPage';
import { moltbookActionTool } from './moltbookAction';
import { waitTool } from './wait';
import { analyzeImageTool } from './analyzeImage';
import { projectMemoryTool } from './projectMemory';
import { recordFindingsTool } from './recordFindings';
import { recallFindingsTool } from './recallFindings';
import { createSvgAssetTool } from './createSvgAsset';
import { processImageAssetTool } from './processImageAsset';
import { runVerificationTool } from './runVerification';
import { moveFileTool } from './moveFile';
import { storeKnowledgeTool } from './storeKnowledge';
import { readMemoryCategoryTool } from './readMemoryCategory';
import { promoteMemoryToSkillTool } from './promoteMemoryToSkill';
import { extractYoutubeTranscriptTool } from './extractYoutubeTranscript';
import { summarizeTextTool } from './summarizeText';
import { reportPlanStatusTool } from './reportPlanStatus';
import { peekAtContextTool } from './peekAtContext';
import { readFileRelationsTool } from './readFileRelations';
import { searchWikipediaTool } from './searchWikipedia';
import { searchStackOverflowTool } from './searchStackOverflow';
import { testWebPageTool } from './testWebPage';
import { editCodeTool } from './editCode';
import { updateFunctionTool } from './updateFunction';
import { showSymbolTool } from './showSymbol';
import { getTreeTool } from './getTree';
import { showFileTool } from './showFile';

export const allTools: ToolDefinition[] = [
    searchWebTool,
    searchArxivTool,
    searchWikipediaTool,
    searchStackOverflowTool,
    scrapeWebsiteTool,
    researchWebPageTool,
    testWebPageTool,
    navigateToCodeTool,
    generateCodeTool,
    editCodeTool,
    updateFunctionTool,
    readExternalFileTool,
    readFileTool,
    readFilesTool,
    listFilesTool,
    grepSearchTool,
    findFilesByNameTool,
    deleteFileTool,
    moveFileTool,
    addFilesToContextTool,
    removeFilesFromContextTool,
    peekAtContextTool,
    autoSelectContextFilesTool,
    manageSelectionsTool,
    buildSkillTool,
    manageSkillsTool,
    promoteMemoryToSkillTool,
    projectMemoryTool,
    recordFindingsTool,
    recallFindingsTool,
    storeKnowledgeTool,
    readMemoryCategoryTool,
    readCodeGraphTool,
    updateCodeGraphTool,
    queryArchitectureTool,
    showSymbolTool,
    getTreeTool,
    showFileTool,
    readFileRelationsTool,
    executeCommandTool,
    executePythonScriptTool,
    createPythonEnvironmentTool,
    installPythonDependenciesTool,
    runFileTool,
    runTestsTool,
    setLaunchEntrypointTool,
    setVscodePythonInterpreterTool,
    generateImageTool,
    analyzeImageTool,
    createSvgAssetTool,
    processImageAssetTool,
    requestUserInputTool,
    submitResponseTool,
    editPlanTool,
    reportPlanStatusTool,
    runVerificationTool,
    extractYoutubeTranscriptTool,
    summarizeTextTool,
    rlmReplTool,
    moltbookActionTool,
    waitTool,
    getEnvironmentDetailsTool,
    prepareEnvironmentTool
];

export const enabledToolsList = [
    'show_symbol',
    'read_external_file',
    'read_file',
    'read_files',
    'edit_code',
    'generate_code',
    'update_function',
    'execute_command',
    'run_tests',
    'submit_response',
    'read_code_graph',
    'build_skill',
    'manage_skills',
    'project_memory',
    'record_findings',
    'recall_findings',
    'store_knowledge'
];