import { Worker } from 'node:worker_threads';

export function createAudioJobs({ concurrency = 2, maxQueue = 8 } = {}) {
  const queue = [];
  const workers = new Map();
  let closed = false;
  const unavailable = (message) => Object.assign(new Error(message), { statusCode: 503 });

  function drain() {
    while (workers.size < concurrency && queue.length) {
      const job = queue.shift();
      let worker;
      try {
        worker = new Worker(new URL('./audio-worker.js', import.meta.url), {
          workerData: job.data,
          execArgv: [],
        });
      } catch (error) {
        job.reject(error);
        continue;
      }
      workers.set(worker, job);
      worker.once('message', ({ result, error }) => {
        if (error) job.reject(Object.assign(new Error(error.message), error));
        else job.resolve(result);
      });
      worker.once('error', job.reject);
      worker.once('exit', (code) => {
        job.reject(new Error(`Audio worker exited before returning a result (code ${code}).`));
        workers.delete(worker);
        drain();
      });
    }
  }

  return {
    run(data) {
      if (closed) return Promise.reject(unavailable('오디오 작업 서버가 종료 중입니다.'));
      if (queue.length >= maxQueue) return Promise.reject(unavailable('오디오 작업이 많습니다. 잠시 후 다시 시도하세요.'));
      return new Promise((resolve, reject) => {
        queue.push({ data, resolve, reject });
        drain();
      });
    },
    close() {
      closed = true;
      const error = unavailable('오디오 작업 서버가 종료 중입니다.');
      for (const job of queue.splice(0)) job.reject(error);
      for (const [worker, job] of workers) {
        job.reject(error);
        void worker.terminate();
      }
    },
  };
}
