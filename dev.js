import { spawn } from 'node:child_process';

let shuttingDown = false;

const ttsProcess = spawn(process.execPath, ['tts_server.js'], {
  stdio: 'inherit'
});
const viteProcess = spawn(process.execPath, ['./node_modules/vite/bin/vite.js', '--host', '0.0.0.0'], {
  stdio: 'inherit'
});
const children = [ttsProcess, viteProcess];

function shutdown(exitCode){
  if(shuttingDown) return;
  shuttingDown = true;
  process.exitCode = exitCode;
  for(const child of children){
    if(child && child.exitCode === null) child.kill('SIGTERM');
  }
}

for(const [name, child] of [['pronunciation service', ttsProcess], ['Vite', viteProcess]]){
  child.on('error', error => {
    console.error(`Could not start ${name}:`, error);
    shutdown(1);
  });
  child.on('exit', code => {
    if(!shuttingDown) shutdown(code ?? 1);
  });
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
