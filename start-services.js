const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const services = [
  { name: 'identity-service', file: 'services/identity-service/dist/index.js' },
  { name: 'workflow-service', file: 'services/workflow-service/dist/index.js' },
  { name: 'certificate-service', file: 'services/certificate-service/dist/index.js' },
  { name: 'verification-service', file: 'services/verification-service/dist/index.js' },
  { name: 'notification-service', file: 'services/notification-service/dist/index.js' },
  { name: 'partner-service', file: 'services/partner-service/dist/index.js' }
];

console.log('Starting all SkillPass backend microservices...');

services.forEach(s => {
  const fullPath = path.resolve(s.file);
  const child = spawn(process.execPath, [fullPath], {
    detached: true,
    stdio: 'ignore'
  });
  child.unref();
  console.log(`[STARTED] ${s.name} (PID: ${child.pid})`);
});
