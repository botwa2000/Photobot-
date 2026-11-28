'use strict';
// Bridge for the hidden analyzer window: it can only receive jobs and return results.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('analyzerJobs', {
  onJob: (fn) => ipcRenderer.on('ai:job', (_e, job) => fn(job)),
  done: (jobId, result) => ipcRenderer.send('ai:done', jobId, result),
  failed: (jobId, reason) => ipcRenderer.send('ai:failed', jobId, reason),
  ready: () => ipcRenderer.send('ai:ready'),
});
