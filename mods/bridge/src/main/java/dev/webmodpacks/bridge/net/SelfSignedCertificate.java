package dev.webmodpacks.bridge.net;

import java.io.ByteArrayOutputStream;
import java.math.BigInteger;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/** Minimal pure-JDK self-signed EC certificate generator for direct-connect TLS bootstrap. */
final class SelfSignedCertificate {
    private static final DateTimeFormatter UTC_TIME = DateTimeFormatter.ofPattern("yyMMddHHmmss'Z'").withZone(ZoneOffset.UTC);

    private SelfSignedCertificate() {}

    static void generate(Path certPath, Path keyPath, List<String> configuredNames) throws Exception {
        Set<String> names = new LinkedHashSet<>();
        if (configuredNames != null) {
            for (String raw : configuredNames) {
                if (raw != null && !raw.isBlank()) names.add(raw.trim());
            }
        }
        if (names.isEmpty()) {
            names.add("localhost");
            names.add("127.0.0.1");
            try {
                InetAddress local = InetAddress.getLocalHost();
                if (local.getHostName() != null && !local.getHostName().isBlank()) names.add(local.getHostName());
                if (local.getHostAddress() != null && !local.getHostAddress().isBlank()) names.add(local.getHostAddress());
            } catch (Throwable ignored) {}
        }
        String commonName = names.stream().filter(n -> !isIpLiteral(n)).findFirst().orElse(names.iterator().next());

        KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp256r1"), new SecureRandom());
        KeyPair keyPair = generator.generateKeyPair();

        byte[] algId = seq(oid("1.2.840.10045.4.3.2"));
        byte[] name = seq(set(seq(oid("2.5.4.3"), utf8(commonName))));
        Instant now = Instant.now();
        byte[] validity = seq(utcTime(now.minusSeconds(86400)), utcTime(now.plusSeconds(365L * 86400L)));
        byte[] spki = keyPair.getPublic().getEncoded();

        List<byte[]> generalNames = new ArrayList<>();
        for (String host : names) {
            if (isIpLiteral(host)) {
                try {
                    byte[] ip = InetAddress.getByName(host).getAddress();
                    generalNames.add(tlv(0x87, ip));
                } catch (Throwable ignored) {}
            } else {
                generalNames.add(tlv(0x82, host.getBytes(StandardCharsets.US_ASCII)));
            }
        }
        byte[] san = seq(generalNames.toArray(new byte[0][]));
        byte[] extSan = seq(oid("2.5.29.17"), octet(san));
        byte[] extBasic = seq(oid("2.5.29.19"), bool(true), octet(seq(bool(true))));
        byte[] extKeyUsage = seq(oid("2.5.29.37"), octet(seq(oid("1.3.6.1.5.5.7.3.1"))));
        byte[] extensions = explicit(3, seq(extSan, extBasic, extKeyUsage));

        byte[] serialBytes = new byte[16];
        new SecureRandom().nextBytes(serialBytes);
        serialBytes[0] &= 0x7F;
        if (serialBytes[0] == 0) serialBytes[0] = 1;
        byte[] serial = integer(new BigInteger(1, serialBytes));

        byte[] tbs = seq(
            explicit(0, integer(BigInteger.valueOf(2))),
            serial,
            algId,
            name,
            validity,
            name,
            spki,
            extensions
        );
        Signature signer = Signature.getInstance("SHA256withECDSA");
        signer.initSign(keyPair.getPrivate());
        signer.update(tbs);
        byte[] signature = signer.sign();
        byte[] certDer = seq(tbs, algId, tlv(0x03, concat(new byte[]{0}, signature)));

        String certPem = pem("CERTIFICATE", certDer);
        String keyPem = pem("PRIVATE KEY", keyPair.getPrivate().getEncoded());
        if (certPath.getParent() != null) Files.createDirectories(certPath.getParent());
        if (keyPath.getParent() != null) Files.createDirectories(keyPath.getParent());
        Files.writeString(certPath, certPem, StandardCharsets.UTF_8);
        Files.writeString(keyPath, keyPem, StandardCharsets.UTF_8);
    }

    private static boolean isIpLiteral(String value) {
        return value.indexOf(':') >= 0 || value.matches("\\d{1,3}(\\.\\d{1,3}){3}");
    }

    private static String pem(String type, byte[] der) {
        String b64 = Base64.getMimeEncoder(64, new byte[]{'\n'}).encodeToString(der);
        return "-----BEGIN " + type + "-----\n" + b64 + "\n-----END " + type + "-----\n";
    }

    private static byte[] utcTime(Instant instant) {
        return tlv(0x17, UTC_TIME.format(instant).getBytes(StandardCharsets.US_ASCII));
    }

    private static byte[] integer(BigInteger value) {
        return tlv(0x02, value.toByteArray());
    }

    private static byte[] bool(boolean value) {
        return tlv(0x01, new byte[]{(byte) (value ? 0xFF : 0)});
    }

    private static byte[] octet(byte[] value) {
        return tlv(0x04, value);
    }

    private static byte[] utf8(String value) {
        return tlv(0x0C, value.getBytes(StandardCharsets.UTF_8));
    }

    private static byte[] seq(byte[]... parts) {
        return tlv(0x30, concat(parts));
    }

    private static byte[] set(byte[]... parts) {
        return tlv(0x31, concat(parts));
    }

    private static byte[] explicit(int tag, byte[] content) {
        return tlv(0xA0 | tag, content);
    }

    private static byte[] oid(String dotted) {
        String[] parts = dotted.split("\\.");
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(Integer.parseInt(parts[0]) * 40 + Integer.parseInt(parts[1]));
        for (int i = 2; i < parts.length; i++) {
            long value = Long.parseLong(parts[i]);
            if (value == 0) {
                out.write(0);
                continue;
            }
            byte[] tmp = new byte[10];
            int pos = 0;
            while (value > 0) {
                tmp[pos++] = (byte) (value & 0x7F);
                value >>= 7;
            }
            for (int j = pos - 1; j >= 0; j--) {
                int b = tmp[j] & 0x7F;
                if (j > 0) b |= 0x80;
                out.write(b);
            }
        }
        return tlv(0x06, out.toByteArray());
    }

    private static byte[] tlv(int tag, byte[] content) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(tag);
        int len = content.length;
        if (len < 128) {
            out.write(len);
        } else if (len < 256) {
            out.write(0x81);
            out.write(len);
        } else if (len < 65536) {
            out.write(0x82);
            out.write((len >> 8) & 0xFF);
            out.write(len & 0xFF);
        } else {
            out.write(0x83);
            out.write((len >> 16) & 0xFF);
            out.write((len >> 8) & 0xFF);
            out.write(len & 0xFF);
        }
        out.write(content, 0, content.length);
        return out.toByteArray();
    }

    private static byte[] concat(byte[]... parts) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (byte[] p : parts) {
            if (p != null) out.write(p, 0, p.length);
        }
        return out.toByteArray();
    }
}
