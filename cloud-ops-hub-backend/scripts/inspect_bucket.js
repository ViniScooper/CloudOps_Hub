const { S3Client, ListObjectsV2Command } = require('@aws-sdk/client-s3');

const accessKeyId = process.env.OCI_S3_ACCESS_KEY || process.env.AWS_ACCESS_KEY_ID || '';
const secretAccessKey = process.env.OCI_S3_SECRET_KEY || process.env.AWS_SECRET_ACCESS_KEY || '';
const endpoint = process.env.OCI_S3_ENDPOINT || 'https://compat.objectstorage.sa-saopaulo-1.oraclecloud.com';
const region = process.env.OCI_S3_REGION || 'sa-saopaulo-1';
const bucket = process.env.OCI_BUCKET || 'boteco-sivirino-fotos';

if (!accessKeyId || !secretAccessKey) {
  console.error('Erro: Defina OCI_S3_ACCESS_KEY e OCI_S3_SECRET_KEY nas variáveis de ambiente.');
  process.exit(1);
}

const s3 = new S3Client({
  region,
  endpoint,
  credentials: {
    accessKeyId,
    secretAccessKey
  },
  forcePathStyle: true
});

async function main() {
  console.log(`Testando endpoint ${endpoint}...`);
  try {
    const res = await s3.send(new ListObjectsV2Command({ Bucket: bucket }));
    console.log('Sucesso! Objetos:', res.Contents?.length || 0);
    (res.Contents || []).forEach((o) => {
      console.log(`- ${o.Key}: ${(o.Size / (1024 * 1024)).toFixed(2)} MB`);
    });
  } catch (err) {
    console.error('Erro ao listar:', err);
  }
}

main();
