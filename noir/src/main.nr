// Green energy ZK proof - production design
// All inputs are PRIVATE; the circuit RETURNS one public commitment.
//
// In-circuit:
//   1. verify the two P-256 (secp256r1) signatures under the device pubkey;
//   2. fold pubkey + both signed message hashes into ONE Poseidon commitment;
//   3. return that commitment as the single public output.
//
// On-chain the contract recomputes the same commitment from the real values it knows
// (registered pubkey, device_id, from/to totals -> message hashes), so the legible
// values are checked on-chain while the proof stays small (1 public value) and private.

// pack 32 bytes -> two fields (16 bytes each, never overflows the field)
fn split(b: [u8; 32]) -> [Field; 2] {
    let mut hi: Field = 0;
    let mut lo: Field = 0;
    for i in 0..16 { hi = hi * 256 + b[i] as Field; }
    for i in 0..16 { lo = lo * 256 + b[16 + i] as Field; }
    [hi, lo]
}

fn main(
    pub_key_x: [u8; 32],
    pub_key_y: [u8; 32],
    hash_from: [u8; 32],
    hash_to:   [u8; 32],
    sig_from:  [u8; 64],
    sig_to:    [u8; 64],
) -> pub Field {
    // 1) verify both device signatures over their message hashes
    assert(std::ecdsa_secp256r1::verify_signature(pub_key_x, pub_key_y, sig_from, hash_from));
    assert(std::ecdsa_secp256r1::verify_signature(pub_key_x, pub_key_y, sig_to, hash_to));

    // 2) fold pubkey + both hashes into one Poseidon commitment
    let xf = split(pub_key_x);
    let yf = split(pub_key_y);
    let hf = split(hash_from);
    let ht = split(hash_to);
    let input: [Field; 8] = [xf[0], xf[1], yf[0], yf[1], hf[0], hf[1], ht[0], ht[1]];

    // 3) return as the single public output
    std::hash::poseidon2::Poseidon2::hash(input, 8)
}
