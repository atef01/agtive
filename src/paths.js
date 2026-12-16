import os from 'node:os';
import path from 'node:path';

export function getAgtiveHome(env = process.env) {
  const configured = env.AGTIVE_HOME;
  if (configured && configured.trim()) {
    return path.resolve(configured.trim());
  }
  return path.join(os.homedir(), '.agtive');
}

export function getIndexPath(home = getAgtiveHome()) {
  return path.join(home, 'index.jsonl');
}

export function getReportsDir(home = getAgtiveHome()) {
  return path.join(home, 'reports');
}

export function getReportPath(reportFile, home = getAgtiveHome()) {
  return path.join(home, reportFile);
}
