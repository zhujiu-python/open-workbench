/** OS-backed encryption adapter; no plaintext fallback is permitted. */
export function createSecretCodec(safeStorage){
  async function ready(){
    if(safeStorage.getSelectedStorageBackend?.()==='basic_text')throw new Error('当前系统不支持加密保存密钥。');
    const available=typeof safeStorage.isAsyncEncryptionAvailable==='function'?await safeStorage.isAsyncEncryptionAvailable():safeStorage.isEncryptionAvailable?.();
    if(!available)throw new Error('当前系统无法安全保存密钥。');
  }
  return{
    async seal(value){await ready();if(typeof value!=='string')throw new Error('密钥内容格式无效。');const result=typeof safeStorage.encryptStringAsync==='function'?await safeStorage.encryptStringAsync(value):safeStorage.encryptString(value);const bytes=Buffer.isBuffer(result)?result:result?.result;if(!Buffer.isBuffer(bytes))throw new Error('系统加密返回格式无效。');return bytes;},
    async unseal(value){await ready();if(!Buffer.isBuffer(value))throw new Error('密文格式无效。');const result=typeof safeStorage.decryptStringAsync==='function'?await safeStorage.decryptStringAsync(value):safeStorage.decryptString(value);const plain=typeof result==='string'?result:result?.result;if(typeof plain!=='string')throw new Error('系统解密返回格式无效。');return plain;},
  };
}
