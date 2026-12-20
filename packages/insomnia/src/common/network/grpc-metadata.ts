/**
 * One gRPC metadata entry as it crosses the IPC boundary. A metadata value is either ASCII or
 * binary; binary (`-bin`) values are base64-encoded so the entry stays plain data.
 */
export interface GrpcMetadataEntry {
  name: string;
  value: string;
}
