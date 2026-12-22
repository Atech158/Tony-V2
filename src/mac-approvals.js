const fail = (status, message) => Object.assign(new Error(message), { status });

export function macApprovals(worker) {
  let task;
  const busy = new Set(['opening', 'starting', 'running', 'stopping', 'uncertain']);

  function snapshot() {
    if (!task) return null;
    if (task.state === 'pending' && Date.now() >= task.expires) task.state = 'expired';
    const { id, text, state, detail } = task;
    return { id, text, state, detail };
  }

  function request(text) {
    if (typeof text !== 'string' || !text.trim() || text.length > 1200 || /[\x00-\x1f\x7f]/.test(text)) {
      throw fail(400, 'Enter a single Mac task of up to 1,200 characters.');
    }
    snapshot();
    if (task?.state === 'uncertain') {
      throw fail(409, 'The last Mac task could not be confirmed. Open Workspace and use Stop Mac worker before retrying.');
    }
    if (task && (task.state === 'pending' || busy.has(task.state))) {
      throw fail(409, 'A Mac task is already pending or running. Open Workspace to check its status or stop it.');
    }
    task = { id: crypto.randomUUID(), text: text.trim(), state: 'pending', expires: Date.now() + 60000 };
    return snapshot();
  }

  async function runRequestedTask(text) {
    if (task?.state === 'running') await status();
    request(text);
    return approve(task.id);
  }

  async function launchApp(text, open) {
    if (task?.state === 'running') await status();
    request(text);
    task.state = 'opening';
    try {
      await open();
      task.state = 'done';
      task.detail = 'macOS accepted the app launch.';
    } catch {
      task.state = 'failed';
      task.detail = 'macOS could not confirm the app launch.';
    }
    return snapshot();
  }

  function cancel(id) {
    snapshot();
    if (task?.id === id && task.state === 'pending') task.state = 'cancelled';
    return snapshot();
  }

  async function approve(id) {
    snapshot();
    if (task?.id !== id || task.state !== 'pending') throw fail(409, 'This approval has closed.');
    task.state = 'starting';
    try {
      const result = await worker.start(task.text);
      if (!Number.isSafeInteger(result.task_id)) throw new Error('Missing task ID');
      task.workerId = result.task_id;
      task.state = 'running';
    } catch {
      task.state = 'uncertain';
      task.detail = 'Start could not be confirmed. Use Stop before submitting another Mac task.';
    }
    if (task.stopRequested) return stop(id);
    return snapshot();
  }

  async function status() {
    const current = task;
    if (current?.state !== 'running') return snapshot();
    try {
      const result = await worker.status(current.workerId);
      if (current === task && current.state === 'running' && result.task_id === current.workerId) {
        if (['done', 'stopped', 'failed'].includes(result.state)) current.state = result.state;
        current.detail = Array.isArray(result.notes) ? result.notes.filter(note => typeof note === 'string').at(-1)?.slice(0, 1600) : undefined;
      }
    } catch {
      if (current === task && current.state === 'running') current.detail = 'Worker status is unavailable. Check Open Skydive or use Stop.';
    }
    return snapshot();
  }

  async function stop(id) {
    if (task?.id === id && task.state === 'starting') {
      task.stopRequested = true;
      task.detail = 'Stop requested. Waiting for the worker to acknowledge start.';
      return snapshot();
    }
    if (task?.id !== id || !['running', 'uncertain'].includes(task.state)) throw fail(409, 'No stoppable Mac task.');
    task.state = 'stopping';
    try {
      const result = await worker.stop();
      if (result.stopped !== true) throw new Error('Missing stop acknowledgment');
      task.state = 'stopped';
      task.detail = 'Stop sent to Open Skydive. Completed input may already have changed the app.';
    } catch {
      task.state = 'uncertain';
      task.detail = 'Could not confirm Stop. Use the emergency stop in Open Skydive or try again.';
    }
    return snapshot();
  }

  return { request, runRequestedTask, launchApp, snapshot, approve, cancel, status, stop };
}
