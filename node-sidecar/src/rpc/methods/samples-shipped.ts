/** 지금까지 앱이 실어 보낸 예제 문서의 내용 지문(sha256): 저장소 이력의 예제 판 4~6 에 든 파일 전부.
 *
 *  예제를 앱 데이터로 복사한 기록(samples-written.json)은 97차부터 남긴다. 그 전 판에서 올린 PC 는 기록이 없어, 예제 판이 바뀔 때
 *  새 예제와 내용이 다른 예제를 모두 "사용자가 고친 것일 수 있다" 고 보아 손대지 않은 예제마다 .bak 을 하나씩 남겼다.
 *  그 자리의 파일이 여기 든 지문이면 앱이 실어 보낸 그대로라 백업 없이 바꾼다.
 *  예제 파일을 바꾸면 새 지문을 더한다(지우지 않는다). tests/review97f-samples-shipped 가 지금 예제가 모두 들었는지 본다 */
export const SHIPPED_SAMPLES = new Set<string>([
  // 1-받은공문_도민체육대회 참가 협조 요청.hwpx
  '2268bb2ec5cbb254d4cfeb95265c1a3b9c8e2bf25d5770beeea7bb81ae6862eb',
  // 1-받은공문_도민체육대회 참가 협조 요청.pdf
  'ee845a95e5db8cb01be79a01a6d5046ef28c439eed924ca5d38a989f2cb77d64',
  // 2-결재전점검_연습.hwpx
  'a007f76b9a7650539a9c7f542cc46771c6b3d5a97410e165f88f35a132c91d01',
  // 3-민원서류_정보공개 청구서.hwpx
  '03612a0a4ba29c618914c033e24c80c187e3d990767484ee72e5648e93d8e77b',
  '4b5c1ecd6a764c61db642c3b6d76a62e8cfa05aa19a82c85aad370e086062d38',
  // 4-보고서_디지털 행정 혁신 추진계획.hwpx
  '21302e12e5dbf25086da7c98864a6c8e11126aa6b7e66fe9a8eb34c26344f21a',
  'ba8d727b4155f7955d31353ca3c92fe5224b809cb3203ea7cd25e18efce5b8dc',
  // 5-버전/교육계획_수정.hwpx
  '33c64dcc85b7d723e72fa91d1c2e42fdcc0676483e5c67939f93054739900f53',
  '7e253f2362a2158cf89e0a74b6e11583c248dc15565f619a7a33a8164c9fe058',
  // 5-버전/교육계획_초안.hwpx
  '7aec366d8ac99134b90841d9488fb0169e4dba4dd0a5e010bc044d64e8484cce',
  '8a0666218ee443a5dcf32d6a7432b2f2f4936bbf7708b4e85376bb4b46df4c6e',
  // 5-버전/교육계획_최종 (2).hwpx
  '07fa449f843e83426d7fda601993da259ed5a882b5c2c46e2c3b094b53583a20',
  'fd3611052712f4e6d9cbdf4e4fac0eea679b722ae2620f752b40ed8c45523e90',
  // 5-버전/교육계획_최종.hwpx
  '2045a6972c4a5de21cc488352e8b7f42498dafceb978ce492cb41d9471206d31',
  '299403a8e52a6bc1a385ebef6615a54926e04e19d77b7be90182848915c6cd33',
  // 5-버전/하반기 예산 집행 현황.hwpx
  '267fd6f7b4543df470b3a6a6151344fe03c552d2aa2d5084bf798608ac3b122d',
  '89e17673f65cfd77ae1e51740222d779a134247aceed14abddeaf7d08c68b7cd',
  // 취합/교육수요조사서_기획예산과.hwpx
  '9fdc618dcc9c753ab4ae5cae4ebff0d4d0a1838bd1e80dd4cdbd749b7e4578ae',
  'f997fdf99434a5f45bb3d077f67b023f89a95e53f8d6bb6774133abee7704144',
  // 취합/교육수요조사서_도시계획과.hwpx
  '304579868a21fbe75effb9333ef0473de628dd094b3ef8310e0f635d3ef17dfb',
  'fb4f4be3692fd63d1252ae4696762a2d7e97adcaf409746a8967419aa4ddb112',
  // 취합/교육수요조사서_민원봉사과.hwpx
  '2ece9f0c70fb59db05a12f33e80ca4dd5dde1d3cc131a2218662e51666ecd785',
  '8776c9c96abfcee4ac23c5fd166405673db141e86defbb17a047d605d4c9de4a',
  // 취합/교육수요조사서_복지정책과.hwpx
  '8a84f980c174e9eeb4f9d4141ce8f89b883286766952856a230bf7025a0ed3ce',
  'cb0ad0c0c66238760de5fc20feb1bf14c10c2a0c59e8028c5c7087feb98a3c42',
  // 취합/교육수요조사서_총무과.hwpx
  '5661db74dd70692f32781b9bd7ccf9543a6a60bde428569b038422356b147edd',
  'eb342e7fdfae47e77049720da9a5c253b7f0308fe3bd59d47359367b131fea5d',
]);
