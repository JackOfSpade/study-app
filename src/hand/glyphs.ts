/**
 * Hershey Simplex (Roman simplex, `futural.jhf`): single-stroke glyphs for
 * printable ASCII (space to tilde), the alphabet the tutor's hand writes in
 * (src/hand/write.ts).
 *
 * Source: futural.jhf from https://github.com/kamalmostafa/hershey-fonts
 * (commit 1356bf2f83d380fcef68c887e88675eb9d445d86, file sha256
 * 4958a1d06ea04709feb530deaab53d1efa1285d0d3e92a4a3edd74d279871ced), the
 * Usenet distribution of the Hershey fonts (the file holds one more record,
 * a filled block for code 127, which is left out). Each string is that file's record
 * for one character with its 8-character header removed, unchanged otherwise:
 * the first two characters are the glyph's left and right edges, then one
 * pair per point, each coordinate being its character code minus that of "R";
 * " R" lifts the pen. y grows downward; the baseline is at 9 and capitals rise
 * to -12.
 *
 * Licence (the glyph data's own, from hershey.txt in that distribution): the
 * fonts "may be used by anyone for any purpose, commercial or otherwise",
 * provided the following acknowledgements are distributed with the data and
 * the data is not converted into the U.S. NTIS distribution format:
 * - The Hershey Fonts were originally created by Dr. A. V. Hershey while
 *   working at the U. S. National Bureau of Standards.
 * - The format of the Font data in this distribution was originally created by
 *   James Hurt, Cognition, Inc., 900 Technology Park Drive, Billerica,
 *   MA 01821.
 * (The GPL in that repository covers its C library and tools, not used here.)
 *
 * Generated from the file by a one-off script; do not edit by hand.
 */

/** One record per character, from code 32 (space) to 126 (tilde). */
export const SIMPLEX: readonly string[] = [
  "JZ", // " "
  "MWRFRT RRYQZR[SZRY", // "!"
  "JZNFNM RVFVM", // "\""
  "H]SBLb RYBRb RLOZO RKUYU", // "#"
  "H\\PBP_ RTBT_ RYIWGTFPFMGKIKKLMMNOOUQWRXSYUYXWZT[P[MZKX", // "$"
  "F^[FI[ RNFPHPJOLMMKMIKIIJGLFNFPGSHVHYG[F RWTUUTWTYV[X[ZZ[X[VYTWT", // "%"
  "E_\\O\\N[MZMYNXPVUTXRZP[L[JZIYHWHUISJRQNRMSKSIRGPFNGMIMKNNPQUXWZY[[[\\Z\\Y", // "&"
  "MWRHQGRFSGSIRKQL", // "'"
  "KYVBTDRGPKOPOTPYR]T`Vb", // "("
  "KYNBPDRGTKUPUTTYR]P`Nb", // ")"
  "JZRLRX RMOWU RWOMU", // "*"
  "E_RIR[ RIR[R", // "+"
  "NVSWRXQWRVSWSYQ[", // ","
  "E_IR[R", // "-"
  "NVRVQWRXSWRV", // "."
  "G][BIb", // "/"
  "H\\QFNGLJKOKRLWNZQ[S[VZXWYRYOXJVGSFQF", // "0"
  "H\\NJPISFS[", // "1"
  "H\\LKLJMHNGPFTFVGWHXJXLWNUQK[Y[", // "2"
  "H\\MFXFRNUNWOXPYSYUXXVZS[P[MZLYKW", // "3"
  "H\\UFKTZT RUFU[", // "4"
  "H\\WFMFLOMNPMSMVNXPYSYUXXVZS[P[MZLYKW", // "5"
  "H\\XIWGTFRFOGMJLOLTMXOZR[S[VZXXYUYTXQVOSNRNOOMQLT", // "6"
  "H\\YFO[ RKFYF", // "7"
  "H\\PFMGLILKMMONSOVPXRYTYWXYWZT[P[MZLYKWKTLRNPQOUNWMXKXIWGTFPF", // "8"
  "H\\XMWPURRSQSNRLPKMKLLINGQFRFUGWIXMXRWWUZR[P[MZLX", // "9"
  "NVROQPRQSPRO RRVQWRXSWRV", // ":"
  "NVROQPRQSPRO RSWRXQWRVSWSYQ[", // ";"
  "F^ZIJRZ[", // "<"
  "E_IO[O RIU[U", // "="
  "F^JIZRJ[", // ">"
  "I[LKLJMHNGPFTFVGWHXJXLWNVORQRT RRYQZR[SZRY", // "?"
  "E`WNVLTKQKOLNMMPMSNUPVSVUUVS RQKOMNPNSOUPV RWKVSVUXVZV\\T]Q]O\\L[JYHWGTFQFNGLHJJILHOHRIUJWLYNZQ[T[WZYYZX RXKWSWUXV", // "@"
  "I[RFJ[ RRFZ[ RMTWT", // "A"
  "G\\KFK[ RKFTFWGXHYJYLXNWOTP RKPTPWQXRYTYWXYWZT[K[", // "B"
  "H]ZKYIWGUFQFOGMILKKNKSLVMXOZQ[U[WZYXZV", // "C"
  "G\\KFK[ RKFRFUGWIXKYNYSXVWXUZR[K[", // "D"
  "H[LFL[ RLFYF RLPTP RL[Y[", // "E"
  "HZLFL[ RLFYF RLPTP", // "F"
  "H]ZKYIWGUFQFOGMILKKNKSLVMXOZQ[U[WZYXZVZS RUSZS", // "G"
  "G]KFK[ RYFY[ RKPYP", // "H"
  "NVRFR[", // "I"
  "JZVFVVUYTZR[P[NZMYLVLT", // "J"
  "G\\KFK[ RYFKT RPOY[", // "K"
  "HYLFL[ RL[X[", // "L"
  "F^JFJ[ RJFR[ RZFR[ RZFZ[", // "M"
  "G]KFK[ RKFY[ RYFY[", // "N"
  "G]PFNGLIKKJNJSKVLXNZP[T[VZXXYVZSZNYKXIVGTFPF", // "O"
  "G\\KFK[ RKFTFWGXHYJYMXOWPTQKQ", // "P"
  "G]PFNGLIKKJNJSKVLXNZP[T[VZXXYVZSZNYKXIVGTFPF RSWY]", // "Q"
  "G\\KFK[ RKFTFWGXHYJYLXNWOTPKP RRPY[", // "R"
  "H\\YIWGTFPFMGKIKKLMMNOOUQWRXSYUYXWZT[P[MZKX", // "S"
  "JZRFR[ RKFYF", // "T"
  "G]KFKULXNZQ[S[VZXXYUYF", // "U"
  "I[JFR[ RZFR[", // "V"
  "F^HFM[ RRFM[ RRFW[ R\\FW[", // "W"
  "H\\KFY[ RYFK[", // "X"
  "I[JFRPR[ RZFRP", // "Y"
  "H\\YFK[ RKFYF RK[Y[", // "Z"
  "KYOBOb RPBPb ROBVB RObVb", // "["
  "KYKFY^", // "\\"
  "KYTBTb RUBUb RNBUB RNbUb", // "]"
  "JZRDJR RRDZR", // "^"
  "I[Ib[b", // "_"
  "NVSKQMQORPSORNQO", // "`"
  "I\\XMX[ RXPVNTMQMONMPLSLUMXOZQ[T[VZXX", // "a"
  "H[LFL[ RLPNNPMSMUNWPXSXUWXUZS[P[NZLX", // "b"
  "I[XPVNTMQMONMPLSLUMXOZQ[T[VZXX", // "c"
  "I\\XFX[ RXPVNTMQMONMPLSLUMXOZQ[T[VZXX", // "d"
  "I[LSXSXQWOVNTMQMONMPLSLUMXOZQ[T[VZXX", // "e"
  "MYWFUFSGRJR[ ROMVM", // "f"
  "I\\XMX]W`VaTbQbOa RXPVNTMQMONMPLSLUMXOZQ[T[VZXX", // "g"
  "I\\MFM[ RMQPNRMUMWNXQX[", // "h"
  "NVQFRGSFREQF RRMR[", // "i"
  "MWRFSGTFSERF RSMS^RaPbNb", // "j"
  "IZMFM[ RWMMW RQSX[", // "k"
  "NVRFR[", // "l"
  "CaGMG[ RGQJNLMOMQNRQR[ RRQUNWMZM\\N]Q][", // "m"
  "I\\MMM[ RMQPNRMUMWNXQX[", // "n"
  "I\\QMONMPLSLUMXOZQ[T[VZXXYUYSXPVNTMQM", // "o"
  "H[LMLb RLPNNPMSMUNWPXSXUWXUZS[P[NZLX", // "p"
  "I\\XMXb RXPVNTMQMONMPLSLUMXOZQ[T[VZXX", // "q"
  "KXOMO[ ROSPPRNTMWM", // "r"
  "J[XPWNTMQMNNMPNRPSUTWUXWXXWZT[Q[NZMX", // "s"
  "MYRFRWSZU[W[ ROMVM", // "t"
  "I\\MMMWNZP[S[UZXW RXMX[", // "u"
  "JZLMR[ RXMR[", // "v"
  "G]JMN[ RRMN[ RRMV[ RZMV[", // "w"
  "J[MMX[ RXMM[", // "x"
  "JZLMR[ RXMR[P_NaLbKb", // "y"
  "J[XMM[ RMMXM RM[X[", // "z"
  "KYTBRCQDPFPHQJRKSMSOQQ RRCQEQGRISJTLTNSPORSTTVTXSZR[Q]Q_Ra RQSSUSWRYQZP\\P^Q`RaTb", // "{"
  "NVRBRb", // "|"
  "KYPBRCSDTFTHSJRKQMQOSQ RRCSESGRIQJPLPNQPURQTPVPXQZR[S]S_Ra RSSQUQWRYSZT\\T^S`RaPb", // "}"
  "F^IUISJPLONOPPTSVTXTZS[Q RISJQLPNPPQTTVUXUZT[Q[O", // "~"
];
