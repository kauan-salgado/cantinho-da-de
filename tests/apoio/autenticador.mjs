// Celular de mentira para os testes: faz o papel do autenticador (Face ID) do WebAuthn.
// Gera uma chave P-256 e devolve as mesmas estruturas que o navegador enviaria.

import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const sha256 = (dados) => createHash('sha256').update(dados).digest();
const b64 = (dados) => Buffer.from(dados).toString('base64url');

const BITS_PADRAO = 0x01 | 0x04; // presença + biometria

export function criarAutenticador({ origem = 'https://cantinho-da-de.netlify.app' } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const id = randomBytes(20);
  const spki = publicKey.export({ format: 'der', type: 'spki' });

  function dadosDoCliente(tipo, desafio, extras = {}) {
    return Buffer.from(
      JSON.stringify({
        type: tipo,
        challenge: b64(Buffer.from(desafio, 'utf8')),
        origin: origem,
        crossOrigin: false,
        ...extras,
      }),
    );
  }

  function dadosDoAutenticador({ rpId = new URL(origem).hostname, bits = BITS_PADRAO, comCredencial = false, idGravado = id } = {}) {
    const cabecalho = Buffer.concat([
      sha256(rpId),
      Buffer.from([comCredencial ? bits | 0x40 : bits]),
      Buffer.alloc(4), // contador de uso
    ]);
    if (!comCredencial) return cabecalho;
    const tamanho = Buffer.alloc(2);
    tamanho.writeUInt16BE(idGravado.length);
    // AAGUID zerado + tamanho + id + (a chave em COSE viria aqui; o servidor não lê).
    return Buffer.concat([cabecalho, Buffer.alloc(16), tamanho, idGravado, Buffer.from([0xa5])]);
  }

  return {
    id: b64(id),
    chavePublica: b64(spki),

    /** O que a página envia ao ativar o celular. `mudar` permite fabricar casos inválidos. */
    registrar(desafio, mudar = {}) {
      return {
        id: b64(id),
        clientDataJSON: b64(dadosDoCliente(mudar.tipo ?? 'webauthn.create', desafio, mudar.cliente)),
        authenticatorData: b64(dadosDoAutenticador({ comCredencial: true, ...mudar.autenticador })),
        publicKey: b64(spki),
        alg: -7,
        ...mudar.campos,
      };
    },

    /** O que a página envia ao abrir o portão. */
    assinar(desafio, mudar = {}) {
      const cliente = dadosDoCliente(mudar.tipo ?? 'webauthn.get', desafio, mudar.cliente);
      const autenticador = dadosDoAutenticador(mudar.autenticador);
      const assinatura = sign('sha256', Buffer.concat([autenticador, sha256(cliente)]), privateKey);
      return {
        id: b64(id),
        clientDataJSON: b64(cliente),
        authenticatorData: b64(autenticador),
        signature: b64(assinatura),
        ...mudar.campos,
      };
    },
  };
}
