import { createConnection } from 'node:net';

export function localSkydive(socketPath) {
  function call(operation, args = {}) {
    return new Promise((resolve, reject) => {
      const socket = createConnection(socketPath);
      let buffer = '';
      socket.setEncoding('utf8');
      const timer = setTimeout(() => socket.destroy(new Error('Mac engine did not respond.')), 12000);
      socket.once('error', reject);
      socket.once('close', () => {
        clearTimeout(timer);
        reject(new Error('Mac engine closed its control channel.'));
      });
      socket.once('connect', () => socket.write(JSON.stringify({ op: operation, ...args }) + '\n'));
      socket.on('data', data => {
        buffer += data;
        if (buffer.length > 262144) return socket.destroy(new Error('Mac engine response is too large.'));
        const end = buffer.indexOf('\n');
        if (end < 0) return;
        try {
          const result = JSON.parse(buffer.slice(0, end));
          if (!Object.hasOwn(result, 'value')) throw new Error('Mac engine has no active native session.');
          resolve(result.value);
        } catch (error) { reject(error); }
        socket.destroy();
      });
    });
  }
  return {
    ready: () => call('tasks'),
    start: text => call('run_task', { text, mode: 'background', check_steps: true }),
    status: id => call('task_status', { id }),
    stop: () => call('stop')
  };
}
