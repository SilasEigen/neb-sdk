// Runs the model of one NEB block on 784 values sent over the serial port, and prints a receipt.
// Before you build it, write neb_model.h into this folder:
//   python -m neb_sdk header models.json --slot 1 --out examples/esp32/neb_esp32/neb_model.h
// Then send one line of 784 digits 0..7 at 115200 baud.
#include "neb_model.h"

static char line[800];
static size_t len = 0;

static void run()
{
  uint8_t x[784];
  int32_t out[2];
  for (int i = 0; i < 784; i++)
    x[i] = (uint8_t)(line[i] - '0');  // a character below '0' wraps above 7 and is refused
  unsigned long t = micros();
  int label = neb_forward(x, out);
  t = micros() - t;
  if (label < 0) {
    Serial.println("{\"error\": \"the values are digits 0..7\"}");
    return;
  }
  // The receipt of neb-sdk, without input_hash: whoever holds the 784 values adds it.
  Serial.printf("{\"network\": \"%s\", \"height\": %d, \"block\": \"%s\", \"committed_in\": \"%s\", "
                "\"state_hash\": \"%s\", \"slot\": %d, \"weights_hash\": \"%s\", \"outputs\": [%ld, %ld], "
                "\"label\": %d, \"micros\": %lu}\n",
                NEB_NETWORK, NEB_HEIGHT, NEB_BLOCK, NEB_COMMITTED_IN, NEB_STATE_HASH, NEB_SLOT, NEB_WEIGHTS_HASH,
                (long)out[0], (long)out[1], label, t);
}

void setup()
{
  Serial.begin(115200);
}

void loop()
{
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\n' || ch == '\r') {
      if (len == 784)
        run();
      else if (len)
        Serial.println("{\"error\": \"send 784 digits on one line\"}");
      len = 0;
    } else if (len < sizeof line) {
      line[len++] = ch;
    }
  }
}
