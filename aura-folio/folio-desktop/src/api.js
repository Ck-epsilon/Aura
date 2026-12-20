import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';

const call = (command, args) => invoke(command, args);

// Only the operations used by the quiet journey are exposed to the interface.
export const api = {
  startupInfo: () => call('startup_info'),
  listMissions: (home) => call('list_missions', { home }),
  getMission: (home, missionId) => call('get_mission', { home, missionId }),
  createMission: (home, data) => call('create_mission', { home, ...data }),
  addCriterion: (home, missionId, text) => call('add_criterion', { home, missionId, text }),
  addFileEvidence: (home, missionId, data) => call('add_file_evidence', { home, missionId, ...data }),
  addHumanEvidence: (home, missionId, data) => call('add_human_evidence', { home, missionId, ...data }),
  linkEvidence: (home, missionId, data) => call('link_evidence', { home, missionId, ...data }),
  retractLink: (home, missionId, data) => call('retract_link', { home, missionId, ...data }),
  recordJudgment: (home, missionId, data) => call('record_judgment', { home, missionId, ...data }),
  updateStatus: () => call('update_status'),
  updateCheck: () => call('update_check', { automatic: false }),
  updateDownload: () => call('update_download'),
  updateInstall: () => call('update_install'),
};

export const chooseFolder = async (title = '选择文件夹') => {
  const selected = await open({ directory: true, multiple: false, title });
  return typeof selected === 'string' ? selected : null;
};

export const chooseFile = async (title = '选择文件') => {
  const selected = await open({ directory: false, multiple: false, title });
  return typeof selected === 'string' ? selected : null;
};

export function toFailure(error) {
  let value = error;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object') value = parsed;
    } catch { /* A plain message is still useful. */ }
  }
  if (value && typeof value === 'object') {
    return {
      code: typeof value.code === 'string' ? value.code : 'UNEXPECTED_ERROR',
      message: typeof value.message === 'string' ? value.message : String(error),
    };
  }
  return { code: 'UNEXPECTED_ERROR', message: String(error) };
}

export function friendlyError(error) {
  const { code, message } = toFailure(error);
  const messages = {
    ACCEPTANCE_NOT_READY: '还有要求没有可用的依据，暂时不能接受。',
    DUPLICATE_LINK: '这份依据已经记在这条要求下了。',
    EVIDENCE_FILE_UNAVAILABLE: '这个文件读不到，可能已移走或正在使用。请换一份仍可读取的文件。',
    FILE_NOT_FOUND: '这个文件读不到，可能已移走或正在使用。请换一份仍可读取的文件。',
    TARGET_NOT_FOUND: '这条要求刚刚发生了变化，请重新看一下再试。',
    MISSION_NOT_FOUND: '这件事的本地记录没有找到，请重新打开数据文件夹。',
  };
  return messages[code] || '这一步没有完成。你写的内容还在，可以再试一次。';
}
