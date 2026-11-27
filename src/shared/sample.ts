import type { Resume } from './resume.js';

/** 처음 실행할 때 넣는 가상 인물의 예시 이력서. */
export const sampleResume: Resume = {
  version: 1,
  basics: {
    name: '김예시',
    headline: '백엔드 개발자 · 경력 4년 2개월',
    email: 'yesi.kim@example.com',
    phone: '010-0000-0000',
    links: ['github.com/yesi-example'],
  },
  sections: [
    {
      id: 's-exp',
      kind: 'experience',
      title: '경력',
      entries: [
        {
          id: 'e-paynote',
          title: '주식회사 페이노트',
          subtitle: '백엔드 개발자',
          period: '2022.03 – 현재',
          bullets: [
            { id: 'b-paynote-1', text: 'Spring Boot + Kotlin 기반 정산 시스템 개발 및 운영' },
            { id: 'b-paynote-2', text: '일 30만 건 정산 배치를 Spring Batch로 재작성, 처리 시간 4시간 → 50분' },
            { id: 'b-paynote-3', text: 'MySQL 슬로우 쿼리 개선(인덱스 재설계, 쿼리 분리)으로 정산 조회 API p95 1.8초 → 220ms' },
            { id: 'b-paynote-4', text: 'Kafka 도입해 결제-정산 서비스 간 이벤트 연동, 정산 누락 장애 월 3건 → 0건' },
            { id: 'b-paynote-5', text: 'AWS ECS 배포 파이프라인(GitHub Actions) 구축, 배포 시간 30분 → 8분' },
            { id: 'b-paynote-6', text: '신입 2명 온보딩 및 코드 리뷰 담당' },
          ],
        },
        {
          id: 'e-shopmate',
          title: '주식회사 쇼핑메이트',
          subtitle: '인턴',
          period: '2021.07 – 2021.12',
          bullets: [
            { id: 'b-shopmate-1', text: '관리자 페이지 주문 조회 API 개발 (Java, Spring MVC, JPA)' },
            { id: 'b-shopmate-2', text: '상품 검색 Elasticsearch 색인 배치 유지보수' },
          ],
        },
      ],
    },
    {
      id: 's-proj',
      kind: 'projects',
      title: '프로젝트',
      entries: [
        {
          id: 'e-recon',
          title: '사내 정산 대사 자동화 도구',
          bullets: [
            { id: 'b-recon-1', text: 'Python으로 PG사 정산 파일과 내부 원장 비교, 수작업 대사 시간 주 6시간 → 30분' },
          ],
        },
        {
          id: 'e-bookmark',
          title: '북마크 요약봇 (개인 프로젝트)',
          bullets: [{ id: 'b-bookmark-1', text: 'FastAPI + OpenAI API, 사용자 120명' }],
        },
      ],
    },
    {
      id: 's-skills',
      kind: 'skills',
      title: '기술',
      entries: [
        {
          id: 'e-skills',
          title: '',
          text: {
            id: 't-skills',
            text: 'Kotlin, Java, Spring Boot, Spring Batch, JPA, MySQL, Redis, Kafka, AWS(ECS, RDS, SQS), Docker, GitHub Actions, Python',
          },
          bullets: [],
        },
      ],
    },
    {
      id: 's-edu',
      kind: 'education',
      title: '학력 · 자격',
      entries: [
        { id: 'e-univ', title: '한국가상대학교', subtitle: '컴퓨터공학과 학사', period: '2015.03 – 2021.02', bullets: [] },
        { id: 'e-cert', title: '정보처리기사', period: '2020', bullets: [] },
      ],
    },
  ],
};
