// Generate self-signed certificate for HTTPS
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { exec } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const certPath = path.join(__dirname, 'cert.pem');
const keyPath = path.join(__dirname, 'key.pem');

// Check if certs already exist
if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
  console.log('✓ SSL certificates already exist');
  process.exit(0);
}

console.log('Generating self-signed SSL certificate...');

// Use OpenSSL to generate self-signed certificate (requires OpenSSL installed)
const cmd = `openssl req -x509 -newkey rsa:2048 -keyout "${keyPath}" -out "${certPath}" -days 365 -nodes -subj "/CN=localhost"`;

exec(cmd, (error, stdout, stderr) => {
  if (error) {
    console.error('❌ Error generating certificate:', error.message);
    console.log('\nFor Windows without OpenSSL, you can:');
    console.log('1. Install OpenSSL from: https://slproweb.com/products/Win32OpenSSL.html');
    console.log('2. Or use Node tools like: npm install -g selfsigned');
    console.log('3. Or skip HTTPS for local development\n');
    process.exit(1);
  }
  console.log('✓ SSL certificate generated successfully');
  console.log(`  Certificate: ${certPath}`);
  console.log(`  Private Key: ${keyPath}`);
  process.exit(0);
});
