const { parse, BaseJavaCstVisitorWithDefaults } = require("java-parser");
const fs = require('fs');

// 1. Read the Java source file (change the filename as needed) 
const source = fs.readFileSync('UserController.java', 'utf8');

// 2. Parse the source into a Concrete Syntax Tree (CST)

const cst = parse(source);

class AnnotationCollector extends BaseJavaCstVisitorWithDefaults {
  constructor() {
    super();
    this.annotations = [];
    this.validateVisitor();
  }
  
  annotation(ctx) {
    // This is the proper way to access annotations in latest version
    const typeName = ctx.typeName[0].children.Identifier[0].image;
    this.annotations.push(typeName);
  }
}

const collector = new AnnotationCollector();
collector.visit(cst);

// 4. Collect annotations from the class subtree
const classAnnotations = collector.annotations;

console.log('Class-level annotations:', classAnnotations);