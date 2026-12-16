export interface IntegrationS3Config {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly publicBaseUrl: string;
}

export function readS3IntegrationConfig(): IntegrationS3Config | null {
  const endpoint = process.env['TEST_S3_ENDPOINT'];
  const bucket = process.env['TEST_S3_BUCKET'];
  const accessKeyId = process.env['TEST_S3_ACCESS_KEY_ID'];
  const secretAccessKey = process.env['TEST_S3_SECRET_ACCESS_KEY'];
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }
  const normalizedEndpoint = endpoint.replace(/\/+$/, '');
  return {
    endpoint: normalizedEndpoint,
    region: process.env['TEST_S3_REGION'] ?? 'us-east-1',
    bucket,
    accessKeyId,
    secretAccessKey,
    publicBaseUrl: (
      process.env['TEST_S3_PUBLIC_BASE_URL'] ?? `${normalizedEndpoint}/${bucket}`
    ).replace(/\/+$/, ''),
  };
}
