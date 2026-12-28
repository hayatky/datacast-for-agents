# 第三者ソフトウェアのライセンス

## @danything/arib

[npm パッケージ @danything/arib 3.2.3](https://www.npmjs.com/package/@danything/arib/v/3.2.3) を変更せずに使用しています。開発元は [danything/denpa の packages/arib](https://github.com/danything/denpa/tree/main/packages/arib) です。コンテナイメージの利用者も、[3.2.3 に対応するソースコード](https://github.com/danything/denpa/tree/56289b3703aa4ffe0b85e007e5459bce41e82cb4/packages/arib) を入手できます。

[Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/)（MPL-2.0）はファイル単位のコピーレフトを定めています。対象ファイルとその変更には引き続き MPL-2.0 が適用されます。コンテナを含め、実行形式を再配布する場合は、対象部分に対応するソースコードを MPL-2.0 の下で入手できるようにし、入手方法を受領者に知らせてください。本プロジェクト独自のファイルには MIT ライセンスを適用しています。

## otya128/web-bml

本プロジェクトの `src/arib/binary-table.ts` は、[otya128/web-bml](https://github.com/otya128/web-bml) のコミット `dfc63a926f990e8fead9aaa0004072a462291d43` にある [client/binary_table.ts](https://github.com/otya128/web-bml/blob/dfc63a926f990e8fead9aaa0004072a462291d43/client/binary_table.ts) を基にした読み取り専用のパーサーです。また、`src/arib/zip-code.ts` は同じコミットの [client/zip_code.ts](https://github.com/otya128/web-bml/blob/dfc63a926f990e8fead9aaa0004072a462291d43/client/zip_code.ts) を参考に郵便番号の範囲を復号します。以下に同プロジェクトのライセンス全文を掲載します。

MIT License

Copyright (c) 2022 otya

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## smol-toml

設定ファイルの読み取りに [smol-toml 1.9.1](https://www.npmjs.com/package/smol-toml/v/1.9.1) を使用しています。以下に BSD-3-Clause ライセンスの全文を掲載します。

Copyright (c) Squirrel Chat et al., All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software without
   specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
